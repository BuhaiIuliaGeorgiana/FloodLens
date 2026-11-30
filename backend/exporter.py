import mimetypes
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

from .supabase_client import get_existing_layer_keys, insert_event_layer, upload_file

SKIP_LAYER_PATTERNS = ("valid_mask", "quality_flags")

ALLOWED_LAYER_TYPES = {
    "satellite_image",
    "flood_extent",
    "buildings",
    "roads",
    "ems_reference",
}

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
    return "image" if source in ("sentinel1", "sentinel2") else "geojson"


def _default_layer_type(source: str) -> str:
    if source in ("sentinel1", "sentinel2"):
        return "satellite_image"
    if source == "osm":
        return "buildings"
    return "flood_extent"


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

    with rasterio.open(tif_path) as src:
        band_count = 3 if (layer_type != "flood_extent" and not is_mndwi and src.count >= 3) else 1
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
) -> int:
    source = result.get("source", "unknown")
    existing = get_existing_layer_keys(event_id)
    saved_count = 0

    observations = _extract_observations(result)

    if not observations and result.get("status") in ("waiting_for_data", "failed"):
        default_type = _default_layer_type(source)
        key = (source, None, default_type)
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
            })
        return 0

    for obs in observations:
        acquired_at = obs.get("acquired_at")
        date_folder = str(acquired_at)[:10] if acquired_at else "unknown"
        files = obs.get("files") or []

        for item in files:
            file_path = item.get("path") or item.get("local_path")
            if not file_path:
                continue
            local_path = Path(file_path)
            if not local_path.exists():
                continue

            kind = (
                item.get("kind")
                if item.get("kind") in ("image", "geojson")
                else _infer_kind(local_path, source)
            )
            raw_layer_type = item.get("layer_type") or item.get("type") or local_path.stem

            stem_lower = local_path.stem.lower()
            raw_lower = raw_layer_type.lower()
            if any(skip in stem_lower or skip in raw_lower for skip in SKIP_LAYER_PATTERNS):
                continue

            layer_type = _normalize_layer_type(raw_layer_type, source, kind)
            key = (source, acquired_at, layer_type)

            if key in existing:
                continue

            bounds = item.get("bounds")
            upload_path = local_path
            if kind == "image" and local_path.suffix.lower() in (".tif", ".tiff"):
                upload_path, bounds = _tif_to_png(local_path, layer_type)
            elif kind == "image" and not bounds:
                bounds = default_bounds

            storage_path = f"{slug}/{source}/{date_folder}/{upload_path.name}"
            upload_file(upload_path, storage_path, _content_type(upload_path))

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
            })
            existing.add(key)
            saved_count += 1

    return saved_count


def _extract_observations(result: dict) -> list[dict]:
    if result.get("observations"):
        normalized = []
        for obs in result["observations"]:
            files = obs.get("files") or obs.get("layers") or []
            normalized.append({
                "acquired_at": obs.get("acquired_at"),
                "files": files,
            })
        return normalized

    top_files = result.get("files")
    if isinstance(top_files, dict) and top_files:
        files = [{"layer_type": k, "path": v} for k, v in top_files.items() if isinstance(v, str)]
        return [{"acquired_at": None, "files": files}]
    if isinstance(top_files, list) and top_files:
        return [{"acquired_at": None, "files": top_files}]

    return []