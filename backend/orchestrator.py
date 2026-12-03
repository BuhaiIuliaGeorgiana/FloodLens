import importlib
import os
from concurrent.futures import ThreadPoolExecutor
from threading import Lock
from datetime import datetime, timedelta, timezone
from pathlib import Path
from shapely.geometry import shape

from .config import OUTPUT_DIR
from .exporter import export_results
from .sentinel_products import publish_products
from .source_details import save_sentinel_details
from .supabase_client import get_event, update_pipeline_run

from sentinel1.pipeline import process_sentinel1
from pipelines.osm.fetch_osm import fetch_osm
from pipelines.osm.exposure import calculate_exposure
from pipelines.osm import analyze_roads

_s2_module = importlib.import_module("sentinel2.pipeline")
process_sentinel2 = _s2_module.process_sentinel2


def _utm_crs_from_aoi(aoi: dict) -> str:
    coords = aoi["coordinates"][0][0]  # [lon, lat]
    lon, lat = coords[0], coords[1]
    zone = int((lon + 180) // 6) + 1
    prefix = 326 if lat >= 0 else 327
    return f"EPSG:{prefix}{zone:02d}"


def build_pipeline_event(db_event: dict) -> dict:
    event_start = datetime.fromisoformat(db_event["started_at"].replace("Z", "+00:00"))
    baseline_start = event_start - timedelta(days=45)

    if db_event.get("ended_at"):
        search_end = datetime.fromisoformat(db_event["ended_at"].replace("Z", "+00:00"))
        # Formularul salvează zilele la miezul nopții, iar căutarea are capăt exclusiv.
        if search_end.hour == search_end.minute == search_end.second == search_end.microsecond == 0:
            search_end += timedelta(days=1)
    else:
        search_end = datetime.now(timezone.utc)

    aoi = db_event["aoi_geojson"]

    return {
        # Sentinel-1 & OSM keys
        "event_id": db_event["id"],
        "id": db_event["id"],
        "slug": db_event["slug"],
        "aoi": aoi,
        "baseline_start": baseline_start.isoformat().replace("+00:00", "Z"),
        "event_start": event_start.isoformat().replace("+00:00", "Z"),
        "search_end": search_end.isoformat().replace("+00:00", "Z"),
        "grid": {
            "crs": _utm_crs_from_aoi(aoi),
            "resolution": 10,
            "origin": [0, 0],
        },
        # Sentinel-2 keys
        "project_id": os.getenv("EE_PROJECT"),
        "before_start": baseline_start.strftime("%Y-%m-%d"),
        "before_end": event_start.strftime("%Y-%m-%d"),
        "during_start": event_start.strftime("%Y-%m-%d"),
        "during_end": search_end.isoformat().replace("+00:00", "Z"),
    }


def _compute_overall_status(source_status: dict[str, str]) -> str:
    states = list(source_status.values())
    if not states:
        return "failed"
    if all(s == "ready" for s in states):
        return "ready"
    if any(s in ("ready", "partial") for s in states):
        return "partial"
    if any(s == "failed" for s in states):
        return "failed"
    return "waiting_for_data"


# Sursele rulează în paralel și împart același dicționar de stări.
_status_lock = Lock()


def _set_source_status(run_id: str, source_status: dict, name: str, value: str) -> None:
    with _status_lock:
        source_status[name] = value
        update_pipeline_run(run_id, source_status=dict(source_status))


def _run_safely(name: str, fn, event: dict, output_dir: str, source_status: dict, run_id: str) -> dict:
    _set_source_status(run_id, source_status, name, "processing")
    normalized = "failed"
    try:
        res = fn(event, output_dir)
        raw_status = res.get("status", "failed")
        status_map = {"SUCCESS": "ready", "NO_DATA": "waiting_for_data"}
        normalized = status_map.get(raw_status, raw_status)
        res["status"] = normalized
        res.setdefault("source", name)
        if normalized != "ready":
            reason = res.get("reason") or res.get("message")
            print(f"[{name} {normalized}] run={run_id}: {reason or 'No source details returned'}", flush=True)
        for observation in res.get("observations") or []:
            if observation.get("status") in {"failed", "waiting_for_data", "partial"}:
                print(
                    f"[{name} observation] run={run_id} "
                    f"id={observation.get('observation_id')}: {observation.get('reason')}",
                    flush=True,
                )
        return res
    except Exception as error:
        print(f"[{name} FAILED] {error}")
        return {
            "event_id": event["event_id"],
            "source": name,
            "status": "failed",
            "reason": str(error),
            "observations": [],
        }
    finally:
        _set_source_status(run_id, source_status, name, normalized)


def _has_flood_file(observation: dict) -> bool:
    candidates = list(observation.get("layers") or [])
    files = observation.get("files")
    if isinstance(files, dict):
        candidates.extend(
            {"type": kind, "path": value if isinstance(value, str) else
             (value or {}).get("path") or (value or {}).get("local_path")}
            for kind, value in files.items()
        )
    elif isinstance(files, list):
        candidates.extend(files)

    for item in candidates:
        if not isinstance(item, dict):
            continue
        path = item.get("path") or item.get("local_path")
        if ("flood" in str(item.get("type") or item.get("layer_type") or "").lower()
                and _is_file(path)):
            return True
    return False


def _is_file(path) -> bool:
    if not isinstance(path, (str, os.PathLike)):
        return False
    try:
        return Path(path).is_file()
    except (OSError, ValueError):
        return False


def road_observation_result(event, obs, osm, folder):
    folder.mkdir(parents=True, exist_ok=True)
    roads = analyze_roads(event, obs, osm, str(folder))
    if roads.get("status") != "ready" or not roads.get("files"):
        raise ValueError(roads.get("reason") or "Analiza drumurilor nu a generat fișiere.")
    return {
        "source": "osm_exposure", "status": "ready",
        "observations": [{
            "observation_id": obs["observation_id"], "acquired_at": obs["acquired_at"],
            "files": roads["files"],
        }],
    }


def _run_exposure(event: dict, observations: list[dict], osm_result: dict, out_dir: str, source_status: dict, run_id: str) -> list[dict]:
    if not isinstance(osm_result, dict) or osm_result.get("status") != "ready" or not observations:
        return []

    source_status["exposure"] = "processing"
    update_pipeline_run(run_id, source_status=source_status)
    exposure_results = []
    road_failed = False

    try:
        for index, obs in enumerate(observations):
            exp = calculate_exposure(event, obs, osm_result, out_dir)
            if isinstance(exp, dict):
                exp.setdefault("source", "exposure")
                exposure_results.append(exp)
            roads_path = osm_result.get("roads") if isinstance(osm_result, dict) else None
            if (obs.get("source") == "sentinel1" and roads_path
                    and _is_file(roads_path) and _has_flood_file(obs)):
                try:
                    road_dir = Path(out_dir) / "road_analysis" / str(index)
                    exposure_results.append(road_observation_result(event, obs, osm_result, road_dir))
                except Exception as error:
                    road_failed = True
                    print(
                        f"[road analysis FAILED] run={run_id} "
                        f"observation={obs.get('observation_id')}: {error}",
                        flush=True,
                    )
        if road_failed:
            source_status["exposure"] = "failed"
        else:
            source_status["exposure"] = "ready" if exposure_results else "waiting_for_data"
    except Exception as error:
        source_status["exposure"] = "failed"
        exposure_results.append({
            "event_id": event["event_id"],
            "source": "exposure",
            "status": "failed",
            "reason": str(error),
            "observations": [],
        })
    finally:
        update_pipeline_run(run_id, source_status=source_status)

    return exposure_results


_event_lock = Lock()

def run_event_pipeline(event_id: str, run_id: str) -> None:
    # Render uses one Uvicorn process. Keep later events queued until memory is free.
    with _event_lock:
        _process_event(event_id, run_id)

def _process_event(event_id: str, run_id: str) -> None:
    update_pipeline_run(run_id, status="processing")

    try:
        db_event = get_event(event_id)
        if not db_event:
            update_pipeline_run(run_id, status="failed", message="Event not found.")
            return

        event = build_pipeline_event(db_event)
        aoi_bounds = list(shape(event["aoi"]).bounds)
        out_dir = str(OUTPUT_DIR / event["slug"] / run_id)
        source_status: dict[str, str] = {}

        ee_error = None
        try:
            import ee
            import google.auth

            project = os.environ["EE_PROJECT"]
            credentials, _ = google.auth.default(
                scopes=["https://www.googleapis.com/auth/earthengine"]
            )
            ee.Initialize(credentials=credentials, project=project)
            print(f"[EE] Inițializare reușită run={run_id}", flush=True)
        except Exception as exc:
            ee_error = f"{type(exc).__name__}: {exc}"
            print(f"[EE FAILED] run={run_id}: {ee_error}", flush=True)

        s2_event = {
            **event,
            "geometry_type": event["aoi"].get("type", "Polygon"),
            "geometry": event["aoi"].get("coordinates"),
            "earth_engine_initialized": ee_error is None,
        }
        
        # Sursele sunt independente; așteptăm doar cea mai lentă, nu suma lor.
        jobs = {}
        if ee_error is None:
            jobs.update(sentinel1=(process_sentinel1, event), sentinel2=(process_sentinel2, s2_event))
        else:
            source_status.update(sentinel1="failed", sentinel2="failed")
        jobs["osm"] = (fetch_osm, event)
        workers = max(1, min(int(os.getenv("PIPELINE_SOURCE_WORKERS", "1")), len(jobs)))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = {name: pool.submit(_run_safely, name, fn, job_event, out_dir, source_status, run_id)
                       for name, (fn, job_event) in jobs.items()}
        results = {name: future.result() for name, future in futures.items()}
        s1_result, s2_result = (
            results.get(source) or {"source": source, "status": "failed", "reason": ee_error, "observations": []}
            for source in ("sentinel1", "sentinel2")
        )
        # Ambele surse s-au încheiat aici; salvăm detaliile lor o singură dată.
        save_sentinel_details(run_id, s1_result, s2_result)
        osm_result = results["osm"]



        all_observations = [
            {**observation, "source": source}
            for source, result in (("sentinel1", s1_result), ("sentinel2", s2_result))
            for observation in (result.get("observations") or [])
        ]
        exposure_results = _run_exposure(event, all_observations, osm_result, out_dir, source_status, run_id)
        for res in [s1_result, s2_result, osm_result, *exposure_results]:
            if res:
                saved = export_results(
                    event_id,
                    run_id,
                    event["slug"],
                    res,
                    default_bounds=aoi_bounds,
                )
                print(f"[EXPORT] run={run_id} source={res.get('source')} saved={saved}", flush=True)
        publish_products(event_id, run_id, s1_result, s2_result, osm_result)
        final_status = _compute_overall_status(source_status)
        update_pipeline_run(run_id, status=final_status, source_status=source_status)

    except Exception as error:
        update_pipeline_run(run_id, status="failed", message=str(error))