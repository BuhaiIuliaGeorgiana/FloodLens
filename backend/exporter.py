import mimetypes
import re
from datetime import datetime, timezone
from pathlib import Path
from .supabase_client import get_existing_layer_keys, upload_file, insert_event_layer


def _content_type(path: Path) -> str:
    if path.suffix.lower() == ".geojson":
        return "application/geo+json"
    guessed, _ = mimetypes.guess_type(str(path))
    return guessed or "application/octet-stream"

def _infer_kind(path: Path | None = None, source: str = "") -> str:
    if path is not None:
        if path.suffix.lower() in (".geojson", ".json"):
            return "geojson"
        return "image"
    return "image" if source in ("sentinel1", "sentinel2") else "geojson"

def _default_layer_type(source: str) -> str:
    if source in ("sentinel1", "sentinel2"):
        return "satellite_image"
    if source == "osm":
        return "buildings"
    return "flood_extent"

ALLOWED_LAYER_TYPES = {
    "satellite_image",
    "flood_extent",
    "valid_coverage",
    "buildings",
    "roads",
    "ems_reference",
}

# Straturile unei observatii Sentinel-1 (cu observation_id) care ajung in event_layers, cu formatul asteptat.
# Restul (GeoTIFF-uri, straturi de context, banda VH) nu se exporta pe aceasta cale: erau tipate gresit
# ca flood_extent si ocupau cheia stratului GeoJSON real.
OBSERVATION_LAYER_FORMATS = {
    "flood_extent": ("geojson",),
    "valid_coverage": ("geojson",),
    "satellite_image": ("png",),
}


def _observation_layer_type(item: dict) -> str | None:
    """Tipul exact al unui strat de observatie sau None daca nu trebuie exportat."""
    if item.get("primary") is False:
        return None
    raw = item.get("layer_type") or item.get("type")
    formats = OBSERVATION_LAYER_FORMATS.get(raw)
    if formats is None:
        return None
    declared = (item.get("format") or "").lower()
    if declared and declared not in formats:
        return None
    return raw


def _normalize_timestamp(value: str | None) -> str | None:
    """Aceeasi data in orice format (Z / +00:00 / microsecunde) da aceeasi cheie."""
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return str(value)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).isoformat()


def _safe_segment(value: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", value)[:120]



def _normalize_layer_type(raw_type: str | None, source: str, kind: str) -> str:
    raw = (raw_type or "").lower()
    if raw in ALLOWED_LAYER_TYPES:
        return raw
    if "building" in raw:
        return "buildings"
    if "road" in raw:
        return "roads"
    if "ems" in raw:
        return "ems_reference"
    if any(word in raw for word in ("flood", "mask", "water", "change", "evolution")):
        return "flood_extent"
    if source in ("sentinel1", "sentinel2") and kind == "image":
        return "satellite_image"
    return _default_layer_type(source)
def export_results(
    event_id: str,
    run_id: str,
    slug: str,
    result: dict,
    default_bounds: list[float] | None = None,
) -> int:
    source = result.get("source", "unknown")
    existing = get_existing_layer_keys(event_id)
    saved_count = 0

    observations = _extract_observations(result)

    if not observations and result.get("status") in ("waiting_for_data", "failed"):
        default_type = _default_layer_type(source)
        key = (source, None, default_type, None, None)
        if key not in existing:
            insert_event_layer({
                "event_id": event_id,
                "run_id": run_id,
                "source": source,
                "period": None,
                "layer_type": default_type,
                "kind": _infer_kind(source=source),
                "status": "unavailable",
                "reason": result.get("reason") or "No usable data available yet.",
                "storage_path": None,
                "acquired_at": None,
                "bounds": None,
                "observation_id": None,
            })
        return 0

    for obs in observations:
        acquired_at = obs.get("acquired_at")
        observation_id = obs.get("observation_id")
        date_folder = str(acquired_at)[:10] if acquired_at else "unknown"
        files = obs.get("files") or []

        for item in files:
            file_path = item.get("path") or item.get("local_path")
            if not file_path:
                continue
            local_path = Path(file_path)
            if not local_path.exists():
                continue

            if observation_id:
                # Observatie cu identificator: pastram doar straturile cunoscute, cu tipul lor exact.
                layer_type = _observation_layer_type(item)
                if layer_type is None or local_path.suffix.lower().lstrip(".") not in OBSERVATION_LAYER_FORMATS[layer_type]:
                    continue
                kind = "geojson" if OBSERVATION_LAYER_FORMATS[layer_type] == ("geojson",) else "image"
                storage_folder = f"{slug}/{source}/{date_folder}/{_safe_segment(observation_id)}/{run_id}"
            else:
                kind = (
                    item.get("kind")
                    if item.get("kind") in ("image", "geojson")
                    else _infer_kind(local_path, source)
                )
                raw_layer_type = item.get("layer_type") or item.get("type") or local_path.stem
                layer_type = _normalize_layer_type(raw_layer_type, source, kind)
                storage_folder = f"{slug}/{source}/{date_folder}"
            key = (source, _normalize_timestamp(acquired_at), layer_type, observation_id, run_id if observation_id else None)

            if key in existing:
                continue

            bounds = item.get("bounds")
            if kind == "image" and not bounds:
                bounds = default_bounds

            # Observatii diferite din aceeasi zi nu mai suprascriu acelasi fisier.
            storage_path = f"{storage_folder}/{local_path.name}"
            upload_file(local_path, storage_path, _content_type(local_path))

            insert_event_layer({
                "event_id": event_id,
                "run_id": run_id,
                "source": source,
                "period": item.get("period") if item.get("period") in ("before", "during", "after") else "during",
                "layer_type": layer_type,
                "kind": kind,
                "status": "available",
                "reason": None,
                "storage_path": storage_path,
                "acquired_at": acquired_at,
                "bounds": bounds,
                "observation_id": observation_id,
            })
            existing.add(key)
            saved_count += 1

    return saved_count

def _extract_observations(result: dict) -> list[dict]:
    """Normalize S1 (observations/layers), S2 (files dict), and OSM (files list)."""
    if result.get("observations"):
        normalized = []
        for obs in result["observations"]:
            files = obs.get("files") or obs.get("layers") or []
            normalized.append({
                # observation_id leaga stratul de observatia care l-a produs
                "observation_id": obs.get("observation_id"),
                "acquired_at": obs.get("acquired_at"),
                "files": files,
            })
        return normalized

    top_files = result.get("files")
    if isinstance(top_files, dict) and top_files:
        scenes = (result.get("metadata") or {}).get("scenes") or {}
        before, during = scenes.get("before") or {}, scenes.get("during") or {}
        coverage = top_files.get("valid_coverage_geojson")
        flood = top_files.get("flood_extent_geojson")
        if coverage and flood and before.get("id") and during.get("id") and during.get("date_utc"):
            # Păstrăm fișierele existente și exportăm perechea vectorială împreună.
            imagery = [{"layer_type": key, "path": value} for key, value in top_files.items()
                       if isinstance(value, str) and key not in ("valid_coverage_geojson", "flood_extent_geojson")]
            return [
                {"observation_id": f"{during['id']}__{before['id']}",
                 "acquired_at": _normalize_timestamp(during["date_utc"]),
                 "files": [{"layer_type": "valid_coverage", "path": coverage},
                           {"layer_type": "flood_extent", "path": flood}]},
                {"observation_id": None, "acquired_at": None, "files": imagery},
            ]
        files = [{"layer_type": k, "path": v} for k, v in top_files.items() if isinstance(v, str)]
        return [{"observation_id": None, "acquired_at": None, "files": files}]
    if isinstance(top_files, list) and top_files:
        return [{"observation_id": None, "acquired_at": None, "files": top_files}]

    return []