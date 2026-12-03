from supabase import create_client, Client
from .config import SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, STORAGE_BUCKET
from pathlib import Path
supabase: Client = create_client(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)


def get_event(event_id: str) -> dict | None:
    res = (
        supabase.table("flood_events")
        .select("id, slug, title, started_at, ended_at, aoi_geojson, visibility, created_by, company_id")
        .eq("id", event_id)
        .maybe_single()
        .execute()
    )
    # maybe_single() întoarce None, nu un răspuns gol, când rândul nu există sau nu este vizibil.
    return res.data if res else None


def create_pipeline_run(event_id: str) -> str:
    res = (
        supabase.table("pipeline_runs")
        .insert({"event_id": event_id, "status": "queued", "source_status": {}})
        .execute()
    )
    return res.data[0]["id"]


def update_pipeline_run(
    run_id: str,
    *,
    status: str | None = None,
    source_status: dict[str, str] | None = None,
    message: str | None = None,
) -> None:
    payload = {}
    if status is not None:
        payload["status"] = status
    if source_status is not None:
        payload["source_status"] = source_status
    if message is not None:
        payload["message"] = message
    if payload:
        supabase.table("pipeline_runs").update(payload).eq("id", run_id).execute()

def _normalize_timestamp(value: str | None) -> str | None:
    # Aceeasi normalizare ca in exporter: baza de date intoarce "+00:00", pipeline-ul "Z" cu microsecunde.
    if not value:
        return None
    from datetime import datetime, timezone
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return str(value)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).isoformat()


def get_existing_layer_keys(event_id: str) -> set[tuple[str, str | None, str, str | None, str | None]]:
    res = (
        supabase.table("event_layers")
        .select("source, acquired_at, layer_type, observation_id, run_id")
        .eq("event_id", event_id)
        .execute()
    )
    return {
        (row["source"], _normalize_timestamp(row.get("acquired_at")), row["layer_type"], row.get("observation_id"),
         row.get("run_id") if row.get("observation_id") or row["source"] == "water_depth" else None)
        for row in (res.data or [])
    }

def upload_file(local_path: Path, storage_path: str, content_type: str = "application/octet-stream") -> str:
    with open(local_path, "rb") as f:
        supabase.storage.from_(STORAGE_BUCKET).upload(
            path=storage_path,
            file=f,
            file_options={"content-type": content_type, "upsert": "true"},
        )
    return storage_path

def insert_event_layer(layer_row: dict) -> None:
    supabase.table("event_layers").insert(layer_row).execute()



def update_observation_layer(row: dict) -> None:
    query = supabase.table("event_layers").update({
        key: row[key] for key in ("storage_path", "bounds", "status", "reason", "kind", "period")
    })
    for key in ("event_id", "run_id", "source", "observation_id", "acquired_at", "layer_type"):
        query = query.eq(key, row[key])
    query.execute()
