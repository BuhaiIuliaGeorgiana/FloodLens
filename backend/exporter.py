from .sentinel_products import store
import mimetypes
import re
from datetime import datetime, timezone
from pathlib import Path
import numpy as np
import rasterio
from matplotlib.colors import LinearSegmentedColormap
from PIL import Image
from rasterio.warp import (
    Resampling,
    calculate_default_transform,
    reproject,
    transform_bounds,
)

from .supabase_client import get_existing_layer_keys, upload_file, insert_event_layer, update_observation_layer


MNDWI_COLORMAP = LinearSegmentedColormap.from_list(
    "water_index",
    ["brown", "yellow", "cyan", "blue"],
)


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
    return "image" if source in ("sentinel1", "sentinel2", "water_depth") else "geojson"

def _default_layer_type(source: str) -> str:
    if source in ("sentinel1", "sentinel2"):
        return "satellite_image"
    if source == "water_depth":
        return "water_depth"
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
    "road_segments",
    "road_affected",
    "road_nodata",
    "road_report_pdf",
    "road_report_csv",
    "road_summary",
    "water_depth",    
    "water_depth_m",
}

# Straturile unei observatii Sentinel-1 (cu observation_id) care ajung in event_layers, cu formatul asteptat.
# Restul (GeoTIFF-uri, straturi de context, banda VH) nu se exporta pe aceasta cale: erau tipate gresit
# ca flood_extent si ocupau cheia stratului GeoJSON real.
OBSERVATION_LAYER_FORMATS = {
    "water_depth": ("tif", "tiff"),
    "flood_extent": ("geojson",),
    "valid_coverage": ("geojson",),
    "satellite_image": ("png",),
    # Masca brută 0/1/255 a observației, folosită la evoluția inundației; nu se afișează direct.
    "flood_mask": ("geotiff", "tif"),
    "road_segments": ("geojson",),
    "road_affected": ("geojson",),
    "road_nodata": ("geojson",),
    "road_report_pdf": ("pdf",),
    "road_report_csv": ("csv",),
    "road_summary": ("json",),
}
OBSERVATION_LAYER_KINDS = {
    "water_depth": "image",
    "flood_extent": "geojson",
    "valid_coverage": "geojson",
    "satellite_image": "image",
    "flood_mask": "raster",
    "road_segments": "geojson",
    "road_affected": "geojson",
    "road_nodata": "geojson",
    "road_report_pdf": "document",
    "road_report_csv": "document",
    "road_summary": "document",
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
    if "depth" in raw or source == "water_depth":
        return "water_depth"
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
def _stretch_band(band: np.ndarray, valid: np.ndarray) -> np.ndarray:
    out = np.zeros_like(band, dtype=np.uint8)
    vals = band[valid]
    if vals.size == 0:
        return out
    lo, hi = np.percentile(vals, (2, 98))
    if hi <= lo:
        hi = lo + 1e-6
    scaled = np.clip((band - lo) / (hi - lo), 0.0, 1.0) * 255.0
    out[valid] = scaled[valid].astype(np.uint8)
    return out


def _tif_to_png(tif_path: Path, layer_type: str) -> tuple[Path, list[float]]:
    png_path = tif_path.with_suffix(".png")
    target_crs = "EPSG:3857"
    is_mndwi = "mndwi" in tif_path.stem.lower()
    is_depth = "depth" in tif_path.stem.lower() or layer_type in ("water_depth", "water_depth_m")

    with rasterio.open(tif_path) as src:
        band_count = 3 if (layer_type != "flood_extent" and not is_mndwi and not is_depth and src.count >= 3) else 1
        src_dtype = src.dtypes[0]
        transform, width, height = calculate_default_transform(
            src.crs,
            target_crs,
            src.width,
            src.height,
            *src.bounds,
        )

        projected = np.full((band_count, height, width), np.nan, dtype=np.float32)

        for idx in range(band_count):
            band_num = idx + 1
            values = src.read(band_num).astype(np.float32)
            invalid = (src.read_masks(band_num) == 0) | ~np.isfinite(values)
            if src.nodata is not None and not np.isnan(src.nodata):
                invalid |= values == src.nodata
            values[invalid] = np.nan

            reproject(
                source=values,
                destination=projected[idx],
                src_transform=src.transform,
                src_crs=src.crs,
                src_nodata=np.nan,
                dst_transform=transform,
                dst_crs=target_crs,
                dst_nodata=np.nan,
                resampling=Resampling.nearest,
            )

    projected_bounds = rasterio.transform.array_bounds(height, width, transform)
    bounds = list(transform_bounds(target_crs, "EPSG:4326", *projected_bounds))

    valid = np.all(np.isfinite(projected), axis=0)

    if layer_type == "flood_extent":
        rgba = np.zeros((height, width, 4), dtype=np.uint8)
        mask = valid & (projected[0] > 0)
        rgba[mask] = [0, 119, 255, 190]
    elif is_mndwi:
        scaled = np.zeros((height, width), dtype=np.float32)
        scaled[valid] = np.clip((projected[0][valid] - (-0.5)) / (0.5 - (-0.5)), 0.0, 1.0)
        rgba = MNDWI_COLORMAP(scaled, bytes=True)
        rgba[~valid, 3] = 0
    elif is_depth:
        rgba = np.zeros((height, width, 4), dtype=np.uint8)
        depth_vals = projected[0]
        depth_mask = valid & (depth_vals > 0)
        scaled_depth = np.clip(depth_vals[depth_mask] / 3.0, 0.0, 1.0)
        
        rgba[depth_mask, 0] = ((1 - scaled_depth) * 100).astype(np.uint8)
        rgba[depth_mask, 1] = ((1 - scaled_depth) * 200).astype(np.uint8)
        rgba[depth_mask, 2] = 255
        rgba[depth_mask, 3] = 200
    else:
        rgba = np.zeros((height, width, 4), dtype=np.uint8)
        if band_count >= 3:
            if src_dtype == "uint8":
                for i in range(3):
                    rgba[:, :, i] = np.where(valid, np.clip(projected[i], 0, 255), 0).astype(np.uint8)
            else:
                vals = projected[:3, valid]
                lo, hi = np.percentile(vals, (2, 98)) if vals.size else (0.0, 1.0)
                if hi <= lo:
                    hi = lo + 1e-6
                for i in range(3):
                    scaled = np.clip((projected[i] - lo) / (hi - lo), 0.0, 1.0) * 255.0
                    rgba[:, :, i] = np.where(valid, scaled, 0).astype(np.uint8)
        else:
            gray = _stretch_band(projected[0], valid)
            rgba[:, :, 0] = gray
            rgba[:, :, 1] = gray
            rgba[:, :, 2] = gray
        rgba[:, :, 3] = np.where(valid, 255, 0).astype(np.uint8)

    Image.fromarray(rgba, mode="RGBA").save(png_path)
    return png_path, bounds


def export_results(
    event_id: str,
    run_id: str,
    slug: str,
    result: dict,
    default_bounds: list[float] | None = None,
    *, revision: str | None = None,
) -> int:
    source = result.get("source", "unknown")
    existing = get_existing_layer_keys(event_id)
    saved_count = 0
    provenance = (result.get("mask_observation") or {}) if source == "water_depth" else {}

    observations = _extract_observations(result)

    if not observations and result.get("status") in ("waiting_for_data", "failed"):
        default_type = _default_layer_type(source)
        key = (source, _normalize_timestamp(provenance.get("acquired_at")), default_type,
               provenance.get("observation_id"), run_id if source == "water_depth" else None)
        if key not in existing:
            insert_event_layer({
                "event_id": event_id,
                "run_id": run_id,
                "source": source,
                "period": None,
                "layer_type": default_type,
                "kind": _infer_kind(source=source),
                "status": "unavailable",
                "reason": result.get("reason") or (
                    result.get("message") if source == "water_depth" else None
                ) or "No usable data available yet.",
                "storage_path": None,
                "acquired_at": provenance.get("acquired_at"),
                "bounds": None,
                "observation_id": provenance.get("observation_id"),
                **({"mask_source": provenance["mask_source"]} if provenance.get("mask_source") else {}),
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
                kind = OBSERVATION_LAYER_KINDS[layer_type]
                storage_folder = f"{slug}/{source}/{date_folder}/{_safe_segment(observation_id)}/{run_id}"
            else:
                kind = (
                    item.get("kind")
                    if item.get("kind") in ("image", "geojson")
                    else _infer_kind(local_path, source)
                )
                raw_layer_type = item.get("layer_type") or item.get("type") or local_path.stem
                layer_type = _normalize_layer_type(raw_layer_type, source, kind)
                kind = OBSERVATION_LAYER_KINDS.get(layer_type, kind) if layer_type.startswith("road_") else kind
                storage_folder = f"{slug}/{source}/{date_folder}"
                if source == "water_depth":
                    storage_folder += f"/{run_id}"
            key = (
                source,
                _normalize_timestamp(acquired_at),
                layer_type,
                observation_id,
                run_id if observation_id or source == "water_depth" else None,
            )

            if revision and observation_id:
                storage_folder += f"/{_safe_segment(revision)}"
            elif key in existing:
                continue

            bounds = None if kind == "document" else item.get("bounds")
            upload_path = local_path
            if kind == "image" and local_path.suffix.lower() in (".tif", ".tiff"):
                if any(flag in local_path.stem.lower() for flag in ("valid_mask", "quality_flags")):
                    continue
                upload_path, bounds = _tif_to_png(local_path, layer_type)
            elif kind == "image" and not bounds:
                bounds = default_bounds

            storage_path = f"{storage_folder}/{upload_path.name}"
            if kind == "raster":
                storage_path = f"{event_id}/{run_id}/evolution-inputs/{_safe_segment(observation_id)}/{upload_path.name}"
                store(upload_path, storage_path, "image/tiff")
            else:
                upload_file(upload_path, storage_path, _content_type(upload_path))

            row = {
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
            }
            if provenance.get("mask_source"):
                row["mask_source"] = provenance["mask_source"]
            if key in existing:
                update_observation_layer(row)
            else:
                insert_event_layer(row)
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
    if result.get("source") == "water_depth" and isinstance(top_files, dict) and top_files.get("water_depth_geotiff"):
        obs = result.get("mask_observation") or {}
        return [{**obs, "files": [{"layer_type": "water_depth", "path": top_files["water_depth_geotiff"]}]}]
    if isinstance(top_files, dict) and top_files:
        # The baseline RGB belongs to its own dated scene in sentinel_products.
        top_files = {k:v for k,v in top_files.items() if k not in ("before_true_colour","before_mndwi")}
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
