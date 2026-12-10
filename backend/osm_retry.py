"""Rebuild cartographic products from an existing run without contacting Earth Engine."""
import logging
from collections import defaultdict
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from .config import STORAGE_BUCKET
from .exporter import export_results
from .orchestrator import _compute_overall_status, _event_lock, road_observation_result
from .sentinel_products import store
from .supabase_client import supabase
from pipelines.osm.fetch_osm import fetch_osm
from pipelines.osm.exposure import calculate_exposure


def observations(event, run_id, folder):
    rows = (supabase.table("event_layers").select("source,observation_id,acquired_at,layer_type,storage_path")
            .eq("event_id", event["id"]).eq("run_id", run_id).eq("kind", "geojson")
            .eq("status", "available").in_("source", ["sentinel1", "sentinel2"])
            .in_("layer_type", ["flood_extent", "valid_coverage"]).execute().data or [])
    groups = defaultdict(dict)
    for row in rows:
        key = (row["source"], row["observation_id"], row["acquired_at"])
        if all(key):
            groups[key][row["layer_type"]] = row["storage_path"]
    for index, ((source, obs_id, date), paths) in enumerate(groups.items()):
        if not {"flood_extent", "valid_coverage"} <= paths.keys():
            continue
        dest = folder / str(index)
        dest.mkdir()
        files = []
        for kind, remote in paths.items():
            if not remote or not remote.startswith(f"{event['slug']}/{source}/") or ".." in remote.split("/"):
                raise ValueError("Cale de observație invalidă.")
            local = dest / f"{kind}.geojson"
            local.write_bytes(supabase.storage.from_(STORAGE_BUCKET).download(remote))
            files.append({"type": kind, "path": str(local)})
        yield {"source": source, "observation_id": obs_id, "acquired_at": date, "files": files}, dest


def retry_osm(event, run):
    statuses = dict(run["source_status"])
    products = list(run.get("sentinel_products") or [])
    revision = str(uuid4())
    prefix = f"{event['id']}/{run['id']}/osm-retry/{revision}"
    def publish(path, kind, source, folder, **metadata):
        path = Path(path)
        key = f"{prefix}/{folder}/{path.name}"
        fmt = path.suffix[1:]
        store(path, key, "application/geo+json" if fmt == "geojson" else "application/json")
        products[:] = [p for p in products if not (p.get("source")==source and p.get("layer_type")==kind
                       and (source == "osm" or (p.get("observation_id")==metadata.get("observation_id") and p.get("acquired_at")==metadata.get("acquired_at"))))]
        products.append(dict(source=source, layer_type=kind, storage_path=key, format=fmt, **metadata))

    table = supabase.table("pipeline_runs")
    with _event_lock, TemporaryDirectory() as tmp:
        stage = "osm"
        try:
            root = Path(tmp)
            osm = fetch_osm(event, root)
            if osm["status"] not in ("ready","partial"):
                raise ValueError(osm.get("reason") or "OSM indisponibil.")
            for kind in ("roads", "buildings"):
                if not osm.get(kind):
                    continue
                publish(osm[kind], kind, "osm", "reference", attribution=osm.get("attribution"))
            statuses["osm"] = osm["status"]
            stage = "exposure"
            statuses[stage] = "waiting_for_data"
            for obs, dest in observations(event, run["id"], root):
                result = calculate_exposure(event, obs, osm, dest)
                if result["status"] != "ready":
                    raise ValueError(result.get("reason") or "Calculul expunerii a eșuat.")
                for item in result["files"]:
                    publish(item["path"], item["type"], "osm_exposure", dest.name,
                            observation_id=obs["observation_id"], acquired_at=obs["acquired_at"])
                if obs["source"] == "sentinel1" and osm.get("roads"):
                    roads = road_observation_result(event, obs, osm, dest / "road_analysis")
                    export_results(event["id"], run["id"], event["slug"], roads, revision=revision)
                statuses[stage] = osm["status"]
            message = osm.get("reason")
        except Exception as exc:
            logging.exception("OSM retry failed at %s for %s", stage, run["id"])
            statuses[stage] = "failed"
            message = ("Infrastructura este momentan indisponibilă." if stage == "osm" else "Produsele de expunere nu au putut fi salvate.") + " Poți relua analiza OSM."
        payload = dict(source_status=statuses, status=_compute_overall_status(statuses), message=message)
        if statuses["osm"] in ("partial","ready"):
            payload["sentinel_products"] = products
        table.update(payload).eq("id", run["id"]).execute()
