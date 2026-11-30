"""Prepare small offline GeoJSON layers from the extracted Romania Geofabrik shapefiles."""
import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import pyogrio

from . import config
from .geo_utils import write_geojson


def prepare(folder, bbox):
    west, south, east, north = bbox
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        raise ValueError("Expected west south east north in WGS84")
    root = config.ROOT / "data" / "osm" / "extracts"
    root.mkdir(exist_ok=True, parents=True)
    name = "_".join(str(value) for value in bbox)
    dest = root / name
    if dest.exists():
        raise FileExistsError(f"Extract already present: {dest}")
    with TemporaryDirectory(dir=root) as work:
        staging = Path(work) / "extract"
        staging.mkdir()
        counts = {}
        for kind, filename, columns in (
            ("roads", "gis_osm_roads_free_1.shp", ["osm_id", "name", "fclass"]),
            ("buildings", "gis_osm_buildings_a_free_1.shp", ["osm_id", "name"]),
        ):
            matches = list(folder.rglob(filename))
            if len(matches) != 1:
                raise ValueError(f"Expected one {filename} in {folder}, found {len(matches)}")
            info = pyogrio.read_info(matches[0])
            if str(info["crs"]).upper() != "EPSG:4326":
                raise ValueError(f"Unexpected CRS: {info['crs']}")
            data = pyogrio.read_dataframe(matches[0], columns=columns, bbox=tuple(bbox))
            write_geojson(data, staging / f"{kind}.geojson")
            counts[kind] = len(data)
        (staging / "coverage.json").write_text(json.dumps({"bbox": bbox, "counts": counts,
            "attribution": "© OpenStreetMap contributors / Geofabrik, ODbL 1.0; https://www.openstreetmap.org/copyright"}))
        staging.rename(dest)
    print(dest, counts)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("bbox", nargs=4, type=float, metavar="coordinate")
    args = parser.parse_args()
    prepare(args.folder, args.bbox)
