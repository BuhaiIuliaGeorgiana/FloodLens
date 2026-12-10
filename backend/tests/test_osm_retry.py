import os
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_SERVICE_ROLE_KEY", "test-key")

from backend import main, osm_retry
from fastapi.testclient import TestClient

EVENT = {"id": str(uuid4()), "slug": "test", "aoi_geojson": {"type": "Polygon", "coordinates": [
    [[27.80,45.69],[27.85,45.69],[27.85,45.73],[27.80,45.73],[27.80,45.69]]]}}
SENTINEL = {"source":"sentinel2","layer_type":"mndwi","storage_path":"original"}
RUN = {"id":str(uuid4()), "status":"partial","source_status":{"osm":"failed","sentinel1":"partial","sentinel2":"ready"},
       "sentinel_products":[SENTINEL]}


def test_retry_real_extract_and_exposure(monkeypatch):
    import json
    from importlib import import_module
    module = import_module("pipelines.osm.fetch_osm")
    monkeypatch.setattr(module, "online_features", Mock(side_effect=AssertionError("expected local extract")))
    db = Mock()
    layers = db.table.return_value.select.return_value.eq.return_value.eq.return_value.eq.return_value.eq.return_value
    rows = [{"source":"sentinel1","acquired_at":"2024-09-10","observation_id":"s1",
             "layer_type":kind,"storage_path":"test/sentinel1/"+kind} for kind in ("flood_extent","valid_coverage")]
    layers.in_.return_value.in_.return_value.execute.return_value.data = rows
    db.storage.from_.return_value.download.return_value = json.dumps({
        "type":"FeatureCollection","features":[{"type":"Feature","properties":{},"geometry":EVENT["aoi_geojson"]}]
    }).encode()
    monkeypatch.setattr(osm_retry, "supabase", db)
    monkeypatch.setattr(osm_retry, "store", lambda p,k,m: p.read_bytes())
    from backend import exporter
    inserted, refreshed = [], []
    monkeypatch.setattr(exporter, "get_existing_layer_keys", lambda _: {
        ("osm_exposure", exporter._normalize_timestamp("2024-09-10"), "road_segments", "s1", RUN["id"])
    })
    monkeypatch.setattr(exporter, "upload_file", lambda path, key, mime: path.read_bytes())
    monkeypatch.setattr(exporter, "insert_event_layer", inserted.append)
    monkeypatch.setattr(exporter, "update_observation_layer", refreshed.append)
    osm_retry.retry_osm(EVENT, RUN)
    assert [row["layer_type"] for row in refreshed] == ["road_segments"], db.table.return_value.update.call_args.args[0].get("message")
    assert {row["layer_type"] for row in inserted} == {
        "road_affected", "road_nodata", "road_report_csv", "road_report_pdf", "road_summary"
    }
    assert all(row["kind"] == "document" and row["bounds"] is None for row in inserted if row["layer_type"] in {"road_report_pdf","road_report_csv","road_summary"})
    assert all(row["observation_id"] == "s1" and row["run_id"] == RUN["id"]
               for row in inserted + refreshed)
    payload = db.table.return_value.update.call_args.args[0]
    assert payload["source_status"] == {**RUN["source_status"], "osm":"ready", "exposure":"ready"}
    assert payload["status"] == "partial"
    assert payload["sentinel_products"][0] == SENTINEL
    assert {p["layer_type"] for p in payload["sentinel_products"][1:]} == {
        "roads","buildings","exposed_roads","exposed_buildings","exposure_summary"}


def test_retry_failure_preserves_manifest(monkeypatch):
    db = Mock()
    monkeypatch.setattr(osm_retry, "supabase", db)
    monkeypatch.setattr(osm_retry, "fetch_osm", Mock(side_effect=ValueError("timeout")))
    osm_retry.retry_osm(EVENT,RUN)
    payload = db.table.return_value.update.call_args.args[0]
    assert "sentinel_products" not in payload
    assert payload["source_status"] == RUN["source_status"]
    assert "relua analiza OSM" in payload["message"]


def test_repeated_submission_schedules_one_job(monkeypatch):
    db = Mock()
    latest = db.table.return_value.select.return_value.eq.return_value.order.return_value.limit.return_value
    latest.execute.side_effect = [SimpleNamespace(data=[RUN]), SimpleNamespace(data=[{**RUN,"status":"processing"}])]
    job = Mock()
    monkeypatch.setattr(main,"supabase",db)
    monkeypatch.setattr(main,"authenticated_user",lambda _: "member")
    monkeypatch.setattr(main,"get_event",lambda _: EVENT)
    monkeypatch.setattr(main,"can_process",lambda *_: True)
    monkeypatch.setattr(osm_retry,"retry_osm",job)
    url = f"/events/{EVENT['id']}/runs/{RUN['id']}/retry-osm"
    client = TestClient(main.app)
    assert client.post(url).status_code == client.post(url).status_code == 200
    job.assert_called_once()
    monkeypatch.setattr(main,"can_process",lambda *_: False)
    assert client.post(url).status_code == 404
