"""Sursele rulează în paralel; stările trimise în baza de date rămân complete."""
import os
import threading
from pathlib import Path

os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_SERVICE_ROLE_KEY", "test-key")

from backend import exporter, orchestrator  # noqa: E402

EVENT = {"id": "e1", "slug": "test", "started_at": "2024-09-14T00:00:00Z", "ended_at": "2024-09-25T00:00:00Z",
         "aoi_geojson": {"type": "Polygon", "coordinates": [[[27.9, 45.6], [28.0, 45.6], [28.0, 45.7], [27.9, 45.6]]]}}


def test_sources_run_concurrently_and_statuses_are_kept(monkeypatch, tmp_path):
    # Fiecare sursă așteaptă ca toate trei să fi pornit; secvențial testul ar expira.
    monkeypatch.setenv("PIPELINE_SOURCE_WORKERS", "3")
    started = threading.Barrier(3, timeout=5)
    updates = []

    def source(name, status):
        def run(event, output_dir):
            started.wait()
            return {"source": name, "status": status, "observations": []}
        return run

    monkeypatch.setattr(orchestrator, "process_sentinel1", source("sentinel1", "partial"))
    monkeypatch.setattr(orchestrator, "process_sentinel2", source("sentinel2", "SUCCESS"))
    monkeypatch.setattr(orchestrator, "fetch_osm", source("osm", "failed"))
    monkeypatch.setattr(orchestrator, "process_water_depth", lambda *args: {"status": "NO_DATA", "files": {}})
    monkeypatch.setattr(orchestrator, "get_event", lambda event_id: EVENT)
    monkeypatch.setattr(orchestrator, "export_results", lambda *args, **kwargs: 0)
    monkeypatch.setattr(orchestrator, "publish_products", lambda *args, **kwargs: None)
    saved = []
    monkeypatch.setattr(orchestrator, "save_sentinel_details", lambda run_id, *results: saved.append(results))
    monkeypatch.setattr(orchestrator, "update_pipeline_run", lambda run_id, **kwargs: updates.append(kwargs))
    monkeypatch.setattr(orchestrator, "OUTPUT_DIR", tmp_path)
    monkeypatch.setenv("EE_PROJECT", "test")
    import ee
    import google.auth
    monkeypatch.setattr(google.auth, "default", lambda scopes: (None, None))
    monkeypatch.setattr(ee, "Initialize", lambda **kwargs: None)

    orchestrator.run_event_pipeline("e1", "r1")

    final = updates[-1]
    assert final["source_status"] == {
        "sentinel1": "partial",
        "sentinel2": "ready",
        "osm": "failed",
        "water_depth": "waiting_for_data",
    }
    assert final["status"] == "partial"
    # Detaliile Sentinel se salvează o dată, după ce ambele surse s-au încheiat.
    assert [[r["source"] for r in results] for results in saved] == [["sentinel1", "sentinel2"]]
    # Fiecare actualizare trimite o copie, nu dicționarul modificat ulterior.
    statuses = [u["source_status"] for u in updates if "source_status" in u]
    assert any(s.get("sentinel1") == "processing" for s in statuses)


def test_two_events_do_not_process_at_once(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor

    first_started = threading.Event()
    release = threading.Event()
    second_submitted = threading.Event()
    order = []

    def process(event_id, run_id):
        order.append(("start", run_id))
        if run_id == "1":
            first_started.set()
            assert release.wait(5)
        order.append(("end", run_id))

    def submit_second():
        second_submitted.set()
        orchestrator.run_event_pipeline("b", "2")

    monkeypatch.setattr(orchestrator, "_process_event", process)
    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(orchestrator.run_event_pipeline, "a", "1")
        assert first_started.wait(5)
        second = pool.submit(submit_second)
        assert second_submitted.wait(5)
        release.set()
        first.result()
        second.result()
    assert order == [("start", "1"), ("end", "1"), ("start", "2"), ("end", "2")]


def test_s1_road_files_reach_event_layers_with_observation_metadata(monkeypatch, tmp_path):
    flood_path = tmp_path / "flood.geojson"
    flood_path.write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")
    osm_roads = tmp_path / "osm_roads.geojson"
    osm_roads.write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")
    observation = {
        "source": "sentinel1",
        "status": "ready",
        "observation_id": "s1-observation",
        "acquired_at": "2024-09-15T08:00:00Z",
        "layers": [{"layer_type": "flood_extent", "local_path": str(flood_path)}],
    }
    calls = []

    def analyze(event, obs, osm_data, output_dir):
        calls.append((event, obs, osm_data, output_dir))
        out = Path(output_dir)
        definitions = [
            ("road_segments", "geojson"),
            ("road_affected", "geojson"),
            ("road_nodata", "geojson"),
            ("road_report_pdf", "pdf"),
            ("road_report_csv", "csv"),
            ("road_summary", "json"),
        ]
        files = []
        for layer_type, extension in definitions:
            path = out / f"{layer_type}.{extension}"
            path.write_text(
                '{"type":"FeatureCollection","features":[]}' if extension in ("geojson", "json")
                else "test report",
                encoding="utf-8",
            )
            files.append({
                "type": layer_type,
                "layer_type": layer_type,
                "path": str(path),
                "bounds": [27.7, 45.6, 27.8, 45.7] if extension == "geojson" else None,
            })
        return {"status": "ready", "files": files}

    monkeypatch.setattr(orchestrator, "calculate_exposure", lambda *args: {"status": "ready", "files": []})
    monkeypatch.setattr(orchestrator, "analyze_roads", analyze)
    monkeypatch.setattr(orchestrator, "update_pipeline_run", lambda *args, **kwargs: None)
    results = orchestrator._run_exposure(
        EVENT, [observation], {"status": "ready", "roads": str(osm_roads)},
        str(tmp_path / "run"), {}, "run-123",
    )

    assert len(calls) == 1
    _, called_observation, _, output_dir = calls[0]
    assert called_observation["observation_id"] == "s1-observation"
    assert Path(output_dir) == tmp_path / "run" / "road_analysis" / "0"
    road_result = next(result for result in results if result["source"] == "osm_exposure")

    rows = []
    uploaded = []
    monkeypatch.setattr(exporter, "get_existing_layer_keys", lambda _: set())
    monkeypatch.setattr(
        exporter, "upload_file",
        lambda path, key, content_type: uploaded.append((path, key, content_type)) or key,
    )
    monkeypatch.setattr(exporter, "insert_event_layer", lambda row: rows.append(row.copy()))
    assert exporter.export_results("event-1", "run-123", "test-event", road_result) == 6

    assert {row["layer_type"] for row in rows} == {
        "road_segments", "road_affected", "road_nodata",
        "road_report_pdf", "road_report_csv", "road_summary",
    }
    assert all(row["observation_id"] == "s1-observation" for row in rows)
    assert all(row["acquired_at"] == "2024-09-15T08:00:00Z" for row in rows)
    assert all(row["status"] == "available" for row in rows)
    assert all("/run-123/" in row["storage_path"] for row in rows)
    assert len(uploaded) == 6


def test_road_analysis_failure_does_not_discard_exposure_result(monkeypatch, tmp_path, capsys):
    flood_path = tmp_path / "flood.geojson"
    flood_path.write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")
    osm_roads = tmp_path / "osm_roads.geojson"
    osm_roads.write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")
    observation = {
        "source": "sentinel1",
        "status": "ready",
        "observation_id": "s1-observation",
        "layers": [{"layer_type": "flood_extent", "local_path": str(flood_path)}],
    }

    def fail_analysis(*args):
        raise RuntimeError("test road failure")

    monkeypatch.setattr(orchestrator, "calculate_exposure", lambda *args: {"status": "ready", "files": []})
    monkeypatch.setattr(orchestrator, "analyze_roads", fail_analysis)
    monkeypatch.setattr(orchestrator, "update_pipeline_run", lambda *args, **kwargs: None)
    statuses = {}
    results = orchestrator._run_exposure(
        EVENT, [observation], {"status": "ready", "roads": str(osm_roads)},
        str(tmp_path / "run"), statuses, "run-123",
    )

    assert statuses["exposure"] == "failed"
    assert [result["source"] for result in results] == ["exposure"]
    assert "test road failure" in capsys.readouterr().out


def test_road_layer_names_are_not_normalized_to_roads():
    layer_types = (
        "road_segments", "road_affected", "road_nodata",
        "road_report_pdf", "road_report_csv", "road_summary",
    )
    for layer_type in layer_types:
        assert exporter._normalize_layer_type(layer_type, "osm_exposure", "geojson") == layer_type


def test_s1_flood_extent_is_rasterized_for_water_depth(monkeypatch, tmp_path):
    import ee

    geojson_path = tmp_path / "flood_extent.geojson"
    geojson_path.write_text(
        '{"type":"FeatureCollection","features":[{"type":"Feature","geometry":'
        '{"type":"Polygon","coordinates":[[[27.9,45.6],[28,45.6],[28,45.7],[27.9,45.6]]]},'
        '"properties":{}}]}',
        encoding="utf-8",
    )
    calls = []

    class FakeImage:
        def toByte(self):
            return self

        def paint(self, collection, value):
            calls.append((collection, value))
            return self

        def reproject(self, **kwargs):
            calls.append(kwargs)
            return "depth-mask"

    monkeypatch.setattr(ee, "Geometry", lambda geometry: ("geometry", geometry))
    monkeypatch.setattr(ee, "Feature", lambda geometry: ("feature", geometry))
    monkeypatch.setattr(ee, "FeatureCollection", lambda features: ("collection", features))
    monkeypatch.setattr(ee.Image, "constant", lambda value: FakeImage())

    mask, origin = orchestrator._s1_flood_mask({
        "observations": [
            {"observation_id": "radar-pass", "acquired_at": "2024-09-14T04:21:50Z",
             "layers": [{"layer_type": "flood_extent", "local_path": str(geojson_path)}]},
            {"observation_id": "later-skipped", "layers": []}]
    }, {**EVENT, "aoi": EVENT["aoi_geojson"]})

    assert origin == {"mask_source": "sentinel1", "observation_id": "radar-pass",
                      "acquired_at": "2024-09-14T04:21:50+00:00"}
    assert mask == "depth-mask"
    assert calls[0][1] == 1
    assert calls[0][0][0] == "collection"
    assert calls[1] == {"crs": "EPSG:32635", "scale": 10}


def test_water_depth_step_uses_s2_mask_without_truthiness_checks(monkeypatch, tmp_path):
    class Mask:
        def __bool__(self):
            raise AssertionError("Earth Engine image must not be evaluated as a bool")

    mask = Mask()
    received = []
    monkeypatch.setattr(orchestrator, "update_pipeline_run", lambda *args, **kwargs: None)
    monkeypatch.setattr(orchestrator, "process_water_depth", lambda event, image, out: (
        received.append((image, event["mask_observation"])) or {"status": "SUCCESS", "files": {}}
    ))
    statuses = {}

    result = orchestrator._run_water_depth_step(
        {**EVENT, "aoi": EVENT["aoi_geojson"]},
        {},
        {"ee_objects": {"flood_mask": mask}, "metadata": {"scenes": {
            "before": {"id": "baseline"}, "during": {"id": "during", "date_utc": "2024-09-16 09:17:44"}}}},
        str(tmp_path),
        statuses,
        "run-1",
    )

    assert received == [(mask, {"mask_source": "sentinel2", "observation_id": "during__baseline",
                                "acquired_at": "2024-09-16T09:17:44+00:00"})]
    assert result["status"] == "ready"
    assert statuses["water_depth"] == "ready"


def test_water_depth_export_is_per_run_and_has_map_image(monkeypatch, tmp_path):
    source_tif = tmp_path / "water_depth_m.tif"
    source_tif.write_bytes(b"test")
    preview = tmp_path / "water_depth_m.png"
    preview.write_bytes(b"png")
    rows = []

    monkeypatch.setattr(exporter, "get_existing_layer_keys", lambda _: {
        ("water_depth", None, "water_depth", None, "old-run")
    })
    monkeypatch.setattr(exporter, "_tif_to_png", lambda *_: (preview, [27.8, 45.5, 28.1, 45.8]))
    monkeypatch.setattr(exporter, "upload_file", lambda *_: None)
    monkeypatch.setattr(exporter, "insert_event_layer", lambda row: rows.append(row))

    saved = exporter.export_results(
        "event-1", "new-run", "demo-event",
        {"source": "water_depth", "status": "ready",
         "files": {"water_depth_geotiff": str(source_tif)}},
    )

    assert saved == 1
    assert len(rows) == 1
    assert rows[0]["layer_type"] == "water_depth"
    assert rows[0]["kind"] == "image"
    assert rows[0]["run_id"] == "new-run"
    assert rows[0]["bounds"] == [27.8, 45.5, 28.1, 45.8]


def test_unavailable_water_depth_export_uses_correct_type(monkeypatch):
    rows = []
    monkeypatch.setattr(exporter, "get_existing_layer_keys", lambda _: set())
    monkeypatch.setattr(exporter, "insert_event_layer", lambda row: rows.append(row))

    saved = exporter.export_results(
        "event-1", "run-1", "demo-event",
        {"source": "water_depth", "status": "waiting_for_data", "message": "No valid flood mask.", "files": {}},
    )

    assert saved == 0
    assert rows[0]["layer_type"] == "water_depth"
    assert rows[0]["kind"] == "image"
    assert rows[0]["reason"] == "No valid flood mask."
