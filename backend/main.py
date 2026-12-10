import json
import tempfile
from datetime import date, timedelta
from pathlib import Path
from threading import Lock
from uuid import UUID

from fastapi import BackgroundTasks, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from . import evolution
from .history import get_flood_history
from .property_search import ExposureDataError, search_event_properties
from .config import FRONTEND_ORIGIN
from .sentinel_products import BUCKET, store
from .exporter import _safe_segment
from .orchestrator import run_event_pipeline
from .supabase_client import create_pipeline_run, get_event, supabase

app = FastAPI(title="FloodLens pipeline service")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in FRONTEND_ORIGIN.split(",") if origin.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
_submission_lock = Lock()


@app.get("/health")
def health():
    return {"status": "ok"}


def authenticated_user(authorization: str | None):
    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(401, "Autentifică-te pentru a procesa evenimentul.")
    try:
        user = supabase.auth.get_user(token).user
    except Exception as exc:
        if getattr(exc, "status", None) in (400, 401, 403):
            raise HTTPException(401, "Sesiune invalidă sau expirată.") from exc
        raise HTTPException(503, "Verificarea sesiunii nu este disponibilă momentan.") from exc
    if not user:
        raise HTTPException(401, "Sesiune invalidă.")
    return str(user.id)


def can_process(event: dict, user_id: str) -> bool:
    if event["visibility"] != "private":
        return False
    company_id = event.get("company_id")
    if not company_id:
        return event.get("created_by") == user_id
    active = supabase.table("companies").select("id").eq("id", company_id).is_("archived_at", "null").limit(1).execute().data
    if not active:
        return False
    # Verificăm asocierea și profilul înainte să folosim accesul privilegiat.
    membership = (supabase.table("company_members").select("role")
                  .eq("company_id", company_id).eq("user_id", user_id).limit(1).execute().data)
    if not membership or (membership[0]["role"] != "admin" and event.get("created_by") != user_id):
        return False
    profiles = (supabase.table("company_member_profiles").select("user_id")
                .eq("company_id", company_id).eq("user_id", user_id).limit(1).execute().data)
    return bool(profiles)


@app.post("/events/{event_id}/process")
def trigger_event_processing(event_id: UUID, background_tasks: BackgroundTasks,
                             authorization: str | None = Header(default=None)):
    user_id = authenticated_user(authorization)
    event_id = str(event_id)
    event = get_event(event_id)
    if not event or not can_process(event, user_id):
        raise HTTPException(404, "Eveniment indisponibil sau acces refuzat.")
    if not event.get("aoi_geojson"):
        raise HTTPException(422, "Evenimentul trebuie să aibă o zonă pe hartă.")

    # Într-o instanță cu un worker, cererile simultane refolosesc rularea activă.
    with _submission_lock:
        active = (supabase.table("pipeline_runs").select("id,status").eq("event_id", event_id)
                  .in_("status", ["queued", "processing"]).order("created_at", desc=True).limit(1).execute().data)
        if active:
            return {"run_id": active[0]["id"], "status": active[0]["status"]}
        run_id = create_pipeline_run(event_id)
        background_tasks.add_task(run_event_pipeline, event_id, run_id)
        return {"run_id": run_id, "status": "queued"}


def can_read(event: dict, authorization: str | None) -> bool:
    # Aceeași regulă ca fl_can_read_event din baza de date.
    if not event.get("company_id") and event["visibility"] == "public":
        return True
    if not authorization:
        return False
    user_id = authenticated_user(authorization)
    if not event.get("company_id"):
        return event.get("created_by") == user_id
    member = (supabase.table("company_members").select("user_id")
              .eq("company_id", event["company_id"]).eq("user_id", user_id).limit(1).execute().data)
    return bool(member and supabase.table("company_member_profiles").select("user_id")
                .eq("company_id", event["company_id"]).eq("user_id", user_id).limit(1).execute().data)


class EvolutionRequest(BaseModel):
    first_layer_id: UUID
    second_layer_id: UUID


@app.post("/events/{event_id}/evolution")
def compare_observations(event_id: UUID, request: EvolutionRequest,
                         authorization: str | None = Header(default=None)):
    event_id = str(event_id)
    event = get_event(event_id)
    if not event or not can_read(event, authorization):
        raise HTTPException(404, "Eveniment indisponibil sau acces refuzat.")
    if event.get("company_id") and not supabase.table("companies").select("id").eq("id", event["company_id"]).is_("archived_at","null").limit(1).execute().data:
        raise HTTPException(409, "Firma este arhivată. Comparațiile noi sunt suspendate.")
    ids = [str(request.first_layer_id), str(request.second_layer_id)]
    layers = (supabase.table("event_layers")
              .select("id,source,layer_type,status,storage_path,observation_id,acquired_at,run_id")
              .eq("event_id", event_id).in_("id", ids).execute().data or [])
    if len(layers) != 2 or any(l["layer_type"] != "flood_mask" or l["status"] != "available"
                               or not l["storage_path"] or not l["observation_id"] or not l["acquired_at"]
                               for l in layers):
        raise HTTPException(422, "Alege două observații ale evenimentului care au mască de inundație.")
    if any(layer["source"] != "sentinel1" for layer in layers):
        raise HTTPException(422, "Prima versiune compară doar observații din aceeași sursă.")
    if layers[0]["observation_id"] == layers[1]["observation_id"]:
        raise HTTPException(422, "Alege două observații diferite.")
    first, second = sorted(layers, key=lambda l: l["acquired_at"])

    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        paths = []
        for index, layer in enumerate((first, second)):
            path = folder / f"mask_{index}.tif"
            if not layer["storage_path"].startswith(f"{event_id}/{layer['run_id']}/evolution-inputs/"):
                raise HTTPException(422, "Calea măștii nu aparține rulării.")
            path.write_bytes(supabase.storage.from_(BUCKET).download(layer["storage_path"]))
            paths.append(path)
        tags = {"event_id": event_id,
                "first_observation_id": first["observation_id"], "first_acquired_at": first["acquired_at"],
                "second_observation_id": second["observation_id"], "second_acquired_at": second["acquired_at"]}
        try:
            result = evolution.run_comparison(*paths, aoi=event.get("aoi_geojson"), folder=folder / "out", tags=tags)
        except ValueError as exc:
            raise HTTPException(422, f"Măștile nu pot fi comparate: {exc}") from exc
        summary = {
            **tags,
            "source": first["source"],
            "first_layer_id": first["id"], "second_layer_id": second["id"],
            "areas_ha": result["areas_ha"],
            "categories": {key: label for key, label in evolution.CATEGORIES.values()},
            "grid": result["grid"],
            "acquisition": result["acquisition"],
            "bounds": result["bounds"],
            "rule": "Comparație pixel cu pixel doar unde ambele observații au date valide, în zona evenimentului.",
        }
        prefix = (f"{event_id}/{second['run_id']}/evolution/"
                  f"{_safe_segment(first['observation_id'])}__{_safe_segment(second['observation_id'])}/"
                  f"{first['id']}_{second['id']}")
        summary_path = folder / "out" / "summary.json"
        summary_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
        for key, local, content_type in (("tif_path", result["tif"], "image/tiff"),
                                         ("png_path", result["png"], "image/png"),
                                         ("summary_path", summary_path, "application/json")):
            summary[key] = f"{prefix}/{local.name}"
            store(local, summary[key], content_type)
    return summary


@app.post("/events/{event_id}/runs/{run_id}/retry-osm")
def retry_event_osm(event_id: UUID, run_id: UUID, background_tasks: BackgroundTasks,
                    authorization: str | None = Header(default=None)):
    from .osm_retry import retry_osm

    user_id = authenticated_user(authorization)
    event = get_event(str(event_id))
    if not event or not can_process(event, user_id):
        raise HTTPException(404, "Eveniment indisponibil sau acces refuzat.")
    with _submission_lock:
        rows = (supabase.table("pipeline_runs").select("id,status,source_status,sentinel_products")
                .eq("event_id", str(event_id)).order("created_at", desc=True).limit(1).execute().data)
        if not rows or rows[0]["id"] != str(run_id):
            raise HTTPException(409, "Actualizează starea și folosește ultima rulare.")
        run = rows[0]
        if run["status"] in ("queued", "processing"):
            return {"run_id": run["id"], "status": run["status"]}
        states = run.get("source_status") or {}
        if all(states.get(key) not in ("failed", "partial") for key in ("osm", "exposure")):
            raise HTTPException(409, "Această rulare nu are o eroare OSM sau de expunere.")
        changed = (supabase.table("pipeline_runs").update({
            "status": "processing", "source_status": {**states, "osm": "processing"}, "message": None,
        }).eq("id", str(run_id)).eq("status", run["status"]).execute().data)
        if changed:
            background_tasks.add_task(retry_osm, event, run)
        return {"run_id": str(run_id), "status": "processing"}



@app.get("/events/{event_id}/history")
def event_flood_history(event_id: UUID, years: int = Query(default=3, ge=1, le=10),
                        from_date: date | None = None, to_date: date | None = None,
                        authorization: str | None = Header(default=None)):
    event = get_event(str(event_id))
    if not event or not can_read(event, authorization):
        raise HTTPException(404, "Eveniment indisponibil sau acces refuzat.")
    if not event.get("aoi_geojson"):
        raise HTTPException(422, "Evenimentul nu are o zonă de analiză.")
    end = to_date or date.today()
    start = from_date or end - timedelta(days=365 * years)
    if start > end:
        raise HTTPException(422, "Data de început trebuie să fie înaintea datei de sfârșit.")
    try:
        return get_flood_history(event["aoi_geojson"], start, end)
    except (OSError, ValueError) as exc:
        raise HTTPException(502, "Datele GDACS nu au putut fi încărcate. Încearcă din nou.") from exc


@app.get("/events/{event_id}/search")
def search_event_clients(
    event_id: UUID,
    q: str = Query(min_length=1, max_length=120),
    limit: int = Query(default=20, ge=1, le=50),
    offset: int = Query(default=0, ge=0),
    day: str = Query(default="all", max_length=10),
    run_id: UUID | None = None,
    authorization: str | None = Header(default=None),
):
    event = get_event(str(event_id))
    if not event or not can_read(event, authorization):
        raise HTTPException(404, "Eveniment indisponibil sau acces refuzat.")
    query = q.strip()
    if not query:
        raise HTTPException(422, "Introdu un nume de client sau o adresă.")
    if day != "all":
        try:
            date.fromisoformat(day)
        except ValueError as exc:
            raise HTTPException(422, "Data trebuie să fie în formatul AAAA-LL-ZZ sau «all».") from exc
    try:
        return search_event_properties(
            event,
            query,
            limit,
            offset=offset,
            day=day,
            run_id=str(run_id) if run_id else None,
        )
    except ExposureDataError as exc:
        raise HTTPException(502, str(exc)) from exc


@app.post("/companies/{company_id}/finish-removal")
def finish_company_removal(company_id: UUID, authorization: str | None = Header(default=None)):
    """Resume a database-authorized deletion. Each completed storage batch is durable."""
    from .config import STORAGE_BUCKET
    uid = authenticated_user(authorization)
    cid = str(company_id)
    member = (supabase.table("company_members").select("role").eq("company_id", cid)
              .eq("user_id", uid).eq("role", "admin").limit(1).execute().data)
    pending = supabase.table("companies").select("id").eq("id", cid).eq("deletion_pending", True).limit(1).execute().data
    if not member or not pending:
        raise HTTPException(404, "Ștergerea nu este disponibilă.")
    if STORAGE_BUCKET != "public-demo-layers":
        raise HTTPException(409, "Depozitul de straturi necesită verificarea administratorului.")
    try:
        # Keep requests bounded. The UI can resume after a disconnect or backend restart.
        previous = None
        for _ in range(5):
            batch = supabase.rpc("fl_company_files", {"p_company":cid}).order("bucket").order("object_name").limit(100).execute().data
            if not batch:
                supabase.rpc("fl_finish_company_deletion", {"p_company":cid}).execute()
                return {"complete":True}
            if batch == previous:
                raise RuntimeError("Storage did not remove the requested objects")
            previous = batch
            for bucket in {row["bucket"] for row in batch}:
                supabase.storage.from_(bucket).remove([row["object_name"] for row in batch if row["bucket"] == bucket])
        return {"complete":False}
    except Exception as exc:
        import logging
        logging.exception("Company cleanup incomplete for %s",cid)
        raise HTTPException(503,"Ștergerea este în curs. Reia curățarea pentru fișierele rămase.") from exc
