"""Export and compare real GeoTIFFs using in-memory substitutes for Supabase."""
import os
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import numpy as np
import rasterio
from fastapi.testclient import TestClient
from rasterio.transform import from_origin

os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_SERVICE_ROLE_KEY", "test-key")

from backend import exporter, main


def test_private_mask_export_and_comparison(monkeypatch, tmp_path):
    event_id, run_id = str(uuid4()), str(uuid4())
    rows, objects = [], {}
    event = {"id": event_id, "visibility": "public", "slug": "test", "company_id": None}
    def store(path, key, content_type):
        objects[key] = path.read_bytes()

    monkeypatch.setattr(exporter, "get_existing_layer_keys", lambda _: set())
    monkeypatch.setattr(exporter, "insert_event_layer", lambda row: rows.append(dict(row, id=str(uuid4()))))
    monkeypatch.setattr(exporter, "store", store)
    observations = []
    for day, values in [(15, [0, 1, 255]), (16, [1, 1, 0])]:
        path = tmp_path / f"day{day}.tif"
        with rasterio.open(path, "w", driver="GTiff", width=3, height=1, count=1, dtype="uint8",
                           nodata=255, crs="EPSG:32635", transform=from_origin(500000, 5000000, 10, 10)) as dst:
            dst.write(np.array([values], dtype="uint8"), 1)
        observations.append({"observation_id": f"s1_{day}", "acquired_at": f"2024-09-{day}T08:00:00Z",
                             "layers": [{"layer_type": "flood_mask", "primary": True,
                                         "format": "geotiff", "local_path": str(path)}]})
    assert exporter.export_results(event_id, run_id, "test", {"source": "sentinel1", "observations": observations}) == 2

    db = Mock()
    db.table.return_value.select.return_value.eq.return_value.in_.return_value.execute.return_value = SimpleNamespace(data=rows)
    db.storage.from_.return_value.download.side_effect = objects.__getitem__
    monkeypatch.setattr(main, "get_event", lambda _: event)
    monkeypatch.setattr(main, "supabase", db)
    monkeypatch.setattr(main, "store", store)
    client = TestClient(main.app)
    url = f"/events/{event_id}/evolution"
    request = {"first_layer_id": rows[1]["id"], "second_layer_id": rows[0]["id"]}
    response = client.post(url, json=request)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["areas_ha"]["new"] == result["areas_ha"]["unavailable"] == 0.01
    assert result["first_observation_id"] == "s1_15"
    assert objects[result["png_path"]].startswith(b"\x89PNG")
    assert all(key.startswith(f"{event_id}/{run_id}/") for key in objects)
    assert all(call.args == ("sentinel-products",) for call in db.storage.from_.call_args_list)
    event["visibility"] = "private"
    assert client.post(url, json=request).status_code == 404
