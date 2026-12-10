"""Rebuild missing water/index previews from archived Sentinel-2 rasters for one finished run."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID, uuid4

import rasterio
from rasterio.enums import MaskFlags

from .sentinel_products import BUCKET, optical_preview, store
from .supabase_client import supabase


def backfill(run_id):
    table = supabase.table("pipeline_runs")
    run = table.select("id,event_id,status,updated_at,sentinel_products").eq("id", str(run_id)).single().execute().data
    if run["status"] not in ("ready", "partial", "completed"):
        raise ValueError("Selectează o rulare finalizată.")
    products = run.get("sentinel_products") or []
    prefix = f"{run['event_id']}/{run_id}/sentinel2/"
    changed = 0
    with TemporaryDirectory() as tmp:
        for i, product in enumerate(products):
            if product.get("source") != "sentinel2" or product.get("layer_type") != "mndwi":
                continue
            if product.get("water_preview_path") and product.get("preview_path"):
                continue
            key = product.get("storage_path") or ""
            if not key.startswith(prefix) or ".." in key.split("/") or not key.endswith(".tif") or not product.get("acquired_at"):
                continue
            local = Path(tmp) / f"{i}.tif"
            local.write_bytes(supabase.storage.from_(BUCKET).download(key))
            with rasterio.open(local) as src:
                # Earlier exports with no validity channel may encode masked pixels as zero.
                if MaskFlags.all_valid in src.mask_flag_enums[0] and not (src.read(1) == -9999).any():
                    print(f"Acoperire necunoscută pentru {key}. Omis.")
                    continue
            folder = f"{key.rsplit('/',1)[0]}/previews/{uuid4()}"
            for kind, field in (("mndwi", "preview_path"), ("detected_water", "water_preview_path")):
                png, bounds = optical_preview(local, kind)
                target = f"{folder}/{png.name}"
                store(png, target, "image/png")
                product[field] = target
                product["bounds"] = bounds
            changed += 1
    if changed:
        updated = table.update({"sentinel_products": products}).eq("id", str(run_id)).eq("updated_at", run["updated_at"]).execute()
        if not updated.data:
            raise RuntimeError("Rularea s-a modificat între timp. Reîncearcă.")
    return changed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_id", type=UUID)
    print("Achiziții actualizate:", backfill(parser.parse_args().run_id))
