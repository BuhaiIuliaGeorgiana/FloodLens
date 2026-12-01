"""Sursele rulează în paralel; stările trimise în baza de date rămân complete."""
import os
import threading

os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_SERVICE_ROLE_KEY", "test-key")

from backend import orchestrator  # noqa: E402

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
    assert final["source_status"] == {"sentinel1": "partial", "sentinel2": "ready", "osm": "failed"}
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
