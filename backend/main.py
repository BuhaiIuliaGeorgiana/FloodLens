from threading import Lock
from uuid import UUID

from fastapi import BackgroundTasks, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from .config import FRONTEND_ORIGIN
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
