"""Publish additional Sentinel products separately from the primary exposure layers."""
import logging
import rasterio
from .raster_metrics import depth_summary, optical_change
from pathlib import Path

from .supabase_client import supabase

BUCKET = "sentinel-products"


def candidates(s1, s2, osm=None, depth=None):
    if depth and depth.get("status") == "ready":
        path = depth["files"]["water_depth_geotiff"]
        obs = depth.get("mask_observation") or {}
        yield "water_depth", obs.get("observation_id"), obs.get("acquired_at"), "water_depth_m", {
            "local_path": path, "mask_source": obs.get("mask_source")}
    for obs in s1.get("observations") or []:
        for item in obs.get("layers") or []:
            kind = item["layer_type"]
            if item.get("primary", True) and kind in {"satellite_image", "flood_extent", "valid_coverage"}:
                continue  # Standard exporter already publishes the three primary layers.
            yield "sentinel1", obs["observation_id"], obs.get("acquired_at"), kind, item
    scene = ((s2.get("metadata") or {}).get("scenes") or {}).get("during") or {}
    baseline = ((s2.get("metadata") or {}).get("scenes") or {}).get("before") or {}
    for kind in ("true_colour", "mndwi"):
        path = (s2.get("files") or {}).get("before_" + kind)
        if baseline.get("id") and path:
            yield "sentinel2", baseline["id"], baseline.get("date_utc"), kind, {"local_path": path, "period": "before"}
    for kind, path in (s2.get("files") or {}).items():
        if kind in {"true_colour", "ndwi", "mndwi", "flood_mask", "valid_mask"} and isinstance(path, str):
            yield "sentinel2", scene.get("id") or "during", scene.get("date_utc"), kind, {"local_path": path}

    if osm and osm.get("status") in ("ready","partial"):
        for kind in ("roads", "buildings"):
            if osm.get(kind):
                yield "osm", "reference", None, kind, {"local_path": osm[kind], "attribution": osm.get("attribution")}


def store(path, key, mime):
    with path.open("rb") as stream:
        supabase.storage.from_(BUCKET).upload(key, stream, file_options={"content-type": mime, "upsert": "true"})


def optical_preview(path, kind):
    import numpy as np
    import rasterio
    from PIL import Image
    from rasterio.enums import Resampling
    from rasterio.vrt import WarpedVRT
    from rasterio.warp import transform_bounds

    with rasterio.open(path) as src, WarpedVRT(src, crs="EPSG:3857", add_alpha=True, warp_mem_limit=8) as vrt:
        factor = min(1, (1600 if kind == "true_colour" else 768) / max(vrt.width, vrt.height))
        w, h = max(1, round(vrt.width * factor)), max(1, round(vrt.height * factor))
        count = 3 if kind == "true_colour" else 1
        data = vrt.read(list(range(1, count + 1)), out_shape=(count, h, w), out_dtype="float32",
                        resampling=Resampling.bilinear if kind == "true_colour" else Resampling.nearest)
        valid = (vrt.read(vrt.count, out_shape=(h, w)) > 0) & np.isfinite(data).all(axis=0)
        rgba = np.zeros((h, w, 4), dtype="uint8")
        if kind in {"ndwi", "mndwi", "detected_water"}:
            valid &= (data[0] >= -1) & (data[0] <= 1)
        if valid.any():
            if kind == "true_colour":
                lo, hi = (0, 255) if src.dtypes[0] == "uint8" else np.percentile(data[:, valid], (2, 98))
                rgba[valid, :3] = (255 * np.clip((data[:, valid].T - lo) / max(hi-lo, 1e-6), 0, 1)).astype("uint8")
            elif kind == "mndwi":
                stops = np.linspace(-0.5, 0.5, 4)
                colours = [(165,42,42),(255,255,0),(0,255,255),(0,0,255)]
                rgba[valid, :3] = np.column_stack([np.interp(data[0,valid], stops, channel) for channel in zip(*colours)])
            elif kind == "ndwi":
                scale = np.clip((data[0, valid] + 1) / 2, 0, 1)
                rgba[valid, :3] = np.column_stack((170*(1-scale), 130+55*scale, 55+195*scale))
            elif kind == "detected_water":
                valid &= data[0] > 0.1
                rgba[valid, :3] = (12, 118, 190)
            else:
                valid &= data[0] == 1
                rgba[valid, :3] = (30, 115, 215) if kind == "flood_mask" else (50, 165, 105)
            rgba[valid, 3] = 255 if kind in ("true_colour","mndwi") else 220
        bounds = list(transform_bounds(vrt.crs, "EPSG:4326", *vrt.bounds))
    png = path.with_name(path.stem + ("_water.png" if kind == "detected_water" else "_map.png"))
    Image.fromarray(rgba).save(png)
    return png, bounds


def publish_products(event_id, run_id, s1, s2, osm=None, depth=None):
    products = []
    for source, obs_id, acquired, kind, item in candidates(s1, s2, osm, depth):
        path = Path(item["local_path"])
        band = item.get("band")
        folder = f"{event_id}/{run_id}/{source}/{Path(obs_id or 'estimate').name}/{band or 'common'}"
        key = f"{folder}/{path.name}"
        product = {"source": source, "observation_id": obs_id, "acquired_at": acquired, "layer_type": kind,
                   "band": band, "attribution": item.get("attribution"), "bounds": item.get("bounds"), "format": path.suffix.lower()[1:]}
        if item.get("period"):
            product["period"] = item["period"]
        if item.get("mask_source"):
            product["mask_source"] = item["mask_source"]
        try:
            mime = {".png":"image/png", ".geojson":"application/geo+json", ".tif":"image/tiff"}[path.suffix.lower()]
            store(path, key, mime)
            product["storage_path"] = key
            if source == "water_depth":
                with rasterio.open(path) as src:
                    product["depth_stats"] = depth_summary(src)
            if source == "sentinel2":
                png, bounds = optical_preview(path, kind)
                store(png, f"{folder}/{png.name}", "image/png")
                product.update(preview_path=f"{folder}/{png.name}", bounds=bounds)
                if kind == "mndwi":
                    product["palette"] = "homepage"
                    water, _ = optical_preview(path, "detected_water")
                    store(water, f"{folder}/{water.name}", "image/png")
                    product["water_preview_path"] = f"{folder}/{water.name}"
                    before = (s2.get("files") or {}).get("before_mndwi")
                    baseline = ((s2.get("metadata") or {}).get("scenes") or {}).get("before") or {}
                    if before and item.get("period") != "before" and baseline.get("id"):
                        with rasterio.open(before) as a, rasterio.open(path) as b:
                            product["comparison"] = optical_change(a,b)
                        product["reference_id"] = baseline["id"]

        except Exception:
            logging.exception("Optional Sentinel product failed: %s %s", kind, run_id)
            product["warning"] = "Previzualizarea sau fișierul nu a putut fi publicat."
        products.append(product)
    supabase.table("pipeline_runs").update({"sentinel_products": products}).eq("id", run_id).execute()
