import json

import geopandas as gpd
from shapely.geometry import LineString, box, mapping

from pipelines.osm import analyze_roads


def test_analyze_roads_writes_observation_layers_and_reports(tmp_path):
    event_polygon = box(27.74, 45.59, 27.78, 45.62)
    roads_path = tmp_path / "roads.geojson"
    gpd.GeoDataFrame(
        {
            "osm_id": ["101", "202"],
            "name": ["Main Street", None],
            "fclass": ["primary", "residential"],
            "geometry": [
                LineString([(27.745, 45.605), (27.775, 45.605)]),
                LineString([(27.745, 45.615), (27.775, 45.615)]),
            ],
        },
        crs="EPSG:4326",
    ).to_file(roads_path, driver="GeoJSON")

    flood_path = tmp_path / "flood.geojson"
    gpd.GeoDataFrame({"geometry": [box(27.750, 45.600, 27.755, 45.610)]},
                     crs="EPSG:4326").to_file(flood_path, driver="GeoJSON")
    valid_path = tmp_path / "valid.geojson"
    gpd.GeoDataFrame({"geometry": [box(27.745, 45.600, 27.765, 45.610)]},
                     crs="EPSG:4326").to_file(valid_path, driver="GeoJSON")

    result = analyze_roads(
        {"event_id": "event-1", "aoi": mapping(event_polygon)},
        {
            "source": "sentinel1",
            "status": "ready",
            "observation_id": "s1-observation",
            "acquired_at": "2024-09-15T08:00:00Z",
            "layers": [
                {"layer_type": "flood_extent", "local_path": str(flood_path)},
                {"layer_type": "valid_coverage", "local_path": str(valid_path)},
            ],
        },
        {"roads": str(roads_path)},
        tmp_path / "road-analysis",
    )

    assert result["status"] == "ready"
    assert {item["layer_type"] for item in result["files"]} == {
        "road_segments", "road_affected", "road_nodata",
        "road_report_pdf", "road_report_csv", "road_summary",
    }

    segments = json.loads((tmp_path / "road-analysis" / "road_segments.geojson").read_text(encoding="utf-8"))
    properties = {feature["properties"]["osm_id"]: feature["properties"] for feature in segments["features"]}
    main = properties["101"]
    unnamed = properties["202"]
    assert main["valid_m"] > main["affected_m"] > 0
    assert main["nodata_m"] > 0
    assert main["affected_pct"] > 0
    assert unnamed["name_display"] == "fără nume"
    assert unnamed["valid_m"] == 0
    assert unnamed["affected_pct"] is None
    assert unnamed["nodata_m"] > 0
    assert main["observation_id"] == "s1-observation"
    assert main["observation_date"] == "2024-09-15"
    assert main["source"] == "sentinel1"
    assert main["event_id"] == "event-1"

    affected = json.loads((tmp_path / "road-analysis" / "road_affected.geojson").read_text(encoding="utf-8"))
    nodata = json.loads((tmp_path / "road-analysis" / "road_nodata.geojson").read_text(encoding="utf-8"))
    assert len(affected["features"]) == 1
    assert len(nodata["features"]) == 2
    assert (tmp_path / "road-analysis" / "road_report.pdf").read_bytes().startswith(b"%PDF")
    summary = json.loads((tmp_path / "road-analysis" / "road_summary.json").read_text(encoding="utf-8"))
    assert summary["observation_id"] == "s1-observation"
    assert summary["affected_m"] > 0
