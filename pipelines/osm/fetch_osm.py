import json
from pathlib import Path

from shapely.geometry import box

from .online import online_features
from . import config
from .geo_utils import event_polygon, polygon_hash, write_geojson, make_file
from .sources import read_osm_roads, read_ms_buildings


def fetch_osm(event, output_dir):
    """Buildings (Microsoft) + roads (OSM) for the event polygon.
    Writes buildings.geojson and roads.geojson in output_dir.
    Skips the work if the same polygon was already fetched."""
    out = Path(output_dir)
    out.mkdir(parents=True, exist_ok=True)
    b_path, r_path, meta_path = out / "buildings.geojson", out / "roads.geojson", out / "osm_meta.json"

    poly = event_polygon(event)
    sig = polygon_hash(poly)
    bbox = poly.bounds

    # cache: same polygon + files still there -> nothing to download
    if meta_path.exists() and b_path.exists() and r_path.exists():
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        if meta.get("polygon_hash") == sig:
            return _result(b_path, r_path, meta, poly.bounds, cached=True)

    # roads: clip the lines to the polygon (cut at the edge)
    import geopandas as gpd
    demo = config.ROOT / "data" / "osm"
    stats = demo / "stats.json"
    offline = None
    for manifest in sorted((demo / "extracts").glob("*/coverage.json")):
        coverage = json.loads(manifest.read_text(encoding="utf-8"))
        folder = manifest.parent
        if (box(*coverage["bbox"]).covers(poly) and (folder / "roads.geojson").is_file()
                and (folder / "buildings.geojson").is_file()):
            offline = folder
            break
    if offline is not None:
        roads = gpd.read_file(offline / "roads.geojson", bbox=bbox)
        buildings = gpd.read_file(offline / "buildings.geojson", bbox=bbox)
        source = coverage.get("attribution", "OpenStreetMap / Geofabrik")
        print(f"[osm] Offline extract: {offline.name}", flush=True)
    elif (config.GEOFABRIK_DIR / "gis_osm_roads_free_1.shp").is_file():
        roads = read_osm_roads(bbox)
        buildings = read_ms_buildings(bbox)
        source = "Geofabrik / Microsoft"
    elif (stats.is_file() and (demo / "pechea_roads.geojson").is_file()
          and (demo / "pechea_buildings.geojson").is_file()
          and box(*json.loads(stats.read_text(encoding="utf-8"))["aoi_box_wsen"]).covers(poly)):
        roads = gpd.read_file(demo / "pechea_roads.geojson", bbox=bbox)
        buildings = gpd.read_file(demo / "pechea_buildings.geojson", bbox=bbox)
        source = "Pechea: OpenStreetMap / Microsoft"
    else:
        roads, buildings = online_features(bbox)
        source = "OpenStreetMap / Overpass"

    roads = gpd.clip(roads, poly, keep_geom_type=True) if len(roads) else roads
    if len(roads):
        roads = roads[roads.geom_type.isin(["LineString", "MultiLineString"])].copy()
        roads["is_real_road"] = roads["fclass"].isin(config.REAL_ROADS)

    # buildings: keep WHOLE footprints that touch the polygon (do not cut houses in half)
    if len(buildings):
        buildings = buildings[buildings.intersects(poly)].copy().reset_index(drop=True)
        buildings["building_id"] = buildings.index

    write_geojson(buildings, b_path)
    write_geojson(roads, r_path)

    meta = {
        "polygon_hash": sig,
        "buildings": int(len(buildings)),
        "roads": int(len(roads)),
        "source": source,
        "osm_snapshot_note": "Cartografie de referință; data ei poate diferi de data inundației.",
    }
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return _result(b_path, r_path, meta, bbox, cached=False, b=buildings, r=roads)


def _result(b_path, r_path, meta, bbox, cached, b=None, r=None):
    return {
        "status": "ready",
        "cached": cached,
        "attribution": meta.get("source", "Geofabrik / Microsoft"),
        "buildings": str(b_path),
        "roads": str(r_path),
        "counts": {"buildings": meta["buildings"], "roads": meta["roads"]},
        "files": [
            make_file("osm_buildings", b_path, b, bounds=bbox),
            make_file("osm_roads", r_path, r, bounds=bbox),
        ],
    }
