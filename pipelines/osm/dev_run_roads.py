"""Test the road analysis on a REAL Sentinel-1 output, without Supabase or the backend.
From the repo root:
    python -m pipelines.osm.dev_run_roads <flood_extent.geojson> [valid_coverage.geojson]
The S1 files are in outputs/.../<observation_id>/flood_extent.geojson and valid_coverage.geojson.
Results go to outputs/dev_run_roads/. Open the *.geojson files in QGIS."""
import json
import sys
from pathlib import Path

from shapely.geometry import box, mapping

from pipelines.osm import analyze_roads, config, fetch_osm

if len(sys.argv) < 2:
    sys.exit("Usage: python -m pipelines.osm.dev_run_roads <flood_extent.geojson> [valid_coverage.geojson]")

flood = Path(sys.argv[1]).resolve()
valid = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else None
OUT = config.ROOT / "outputs" / "dev_run_roads"
OUT.mkdir(parents=True, exist_ok=True)

# Event area: the Pechea box. Change it to the area of the S1 run you test.
event = {"event_id": "dev-roads", "name": "Test străzi", "polygon": mapping(box(27.74, 45.58, 27.86, 45.68))}

osm = fetch_osm(event, OUT / "osm")
print("OSM:", osm["counts"], "cached" if osm["cached"] else "downloaded")

layers = [{"layer_type": "flood_extent", "local_path": str(flood)}]
if valid:
    layers.append({"layer_type": "valid_coverage", "local_path": str(valid)})
observation = {"source": "sentinel1", "status": "ready", "observation_id": "dev",
               "acquired_at": None, "layers": layers}

res = analyze_roads(event, observation, osm, OUT / "roads")
print("status:", res["status"], res.get("reason", ""))
print(json.dumps(res["summary"], indent=2, ensure_ascii=False))
for f in res["files"]:
    print(" ", f["type"], "->", f["path"])