"""Offline EE expression, local GeoTIFF and PNG, and the publication contract."""
import os

import ee
import numpy as np
import pytest
import rasterio
from ee.apitestcase import GetAlgorithms
from PIL import Image

os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_SERVICE_ROLE_KEY", "test-key")

from backend import exporter, sentinel_products
from water_depth import outputs, pipeline


def test_missing_mask_does_not_authenticate(monkeypatch, tmp_path):
    monkeypatch.setattr(pipeline, "init_earth_engine", lambda *_: pytest.fail("unexpected auth"))
    result = pipeline.process_water_depth({}, None, tmp_path)
    assert result["status"] == "NO_DATA" and result["files"] == {}


@pytest.mark.parametrize("has_depth", [True, False])
def test_depth_from_ee_graph_to_layer(monkeypatch, tmp_path, has_depth):
    ee.Reset()
    monkeypatch.setattr(ee.data, "_install_cloud_api_resource", lambda: None)
    monkeypatch.setattr(ee.data, "getAlgorithms", GetAlgorithms)
    monkeypatch.setattr(ee.deprecation, "_FetchDataCatalogStac", lambda *args: {})
    ee.Initialize(None, "", project="offline-test")
    monkeypatch.setattr(pipeline, "init_earth_engine", lambda *_: pytest.fail("duplicate auth"))
    event = {"grid": {"crs": "EPSG:32635", "origin": [0, 0], "resolution": 10},
             "earth_engine_initialized": True,
             "aoi": {"type": "Polygon", "coordinates": [[[27.8,45.60],[27.81,45.60],
                     [27.81,45.61],[27.8,45.61],[27.8,45.60]]]}}

    origin = {"mask_source": "sentinel2", "observation_id": "during__before",
              "acquired_at": "2024-09-16T09:17:44+00:00"}
    event["mask_observation"] = origin

    def download(image, grid, band_count):
        graph = image.serialize()
        assert "COPERNICUS/DEM/GLO30" in graph and "Image.reduceNeighborhood" in graph
        data = np.full((band_count, grid["height"], grid["width"]), np.nan, dtype="float32")
        if has_depth:
            data[0, 10:20, 10:20] = 4.5
        return data

    monkeypatch.setattr(outputs, "download_stack", download)
    try:
        result = pipeline.process_water_depth(event, ee.Image.constant(1), tmp_path)
    finally:
        ee.Reset()
    if not has_depth:
        assert result["status"] == "NO_DATA" and not result["files"]
        return
    assert result["status"] == "SUCCESS"
    with rasterio.open(result["files"]["water_depth_geotiff"]) as raster:
        assert origin.items() <= raster.tags().items()
        assert raster.units == ("m",) and raster.nodata == -9999
        assert raster.read(1, masked=True).max() == 4.5
    rows = []
    monkeypatch.setattr(exporter, "get_existing_layer_keys", lambda _: set())
    monkeypatch.setattr(exporter, "insert_event_layer", rows.append)

    def verify_png(path, key, mime):
        with Image.open(path) as img:
            rgba = np.asarray(img)
            assert rgba[:, :, 3].min() == 0
            assert np.any(np.all(rgba == [0, 0, 255, 200], axis=2))
        assert mime == "image/png"

    monkeypatch.setattr(exporter, "upload_file", verify_png)
    for run in ("r1", "r2"):
        assert exporter.export_results("e", run, "demo", result) == 1
    assert all(origin.items() <= row.items() for row in rows)
    assert rows[0]["storage_path"] != rows[1]["storage_path"]
    assert all(r["layer_type"] == "water_depth" and r["kind"] == "image"
               and len(r["bounds"]) == 4 for r in rows)
    products = list(sentinel_products.candidates({}, {}, depth={**result, "status": "ready"}))
    assert products[0][1:3] == (origin["observation_id"], origin["acquired_at"])
    assert products[0][4]["mask_source"] == origin["mask_source"]
    assert products[0][4]["local_path"] == result["files"]["water_depth_geotiff"]
