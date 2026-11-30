from .supabase_client import supabase


def pick(record, keys):
    return {key: record[key] for key in keys if record.get(key) is not None}


def save_sentinel_details(run_id, *results):
    details = {}
    for result in results:
        item = pick(result, ("status", "reason", "message"))
        if result["source"] == "sentinel1":
            item["observations"] = []
            for obs in result.get("observations") or []:
                row = pick(obs, ("observation_id", "acquired_at", "status", "reason",
                                 "scene_ids", "baseline_scene_ids", "comparison", "band_comparison"))
                row["band_results"] = {band: pick(values, ("valid_pixel_count", "potential_flood_pixel_count"))
                                       for band, values in (obs.get("band_results") or {}).items()}
                row.update(pick(obs.get("quality") or {}, ("valid_coverage_pct", "valid_pixel_count",
                                "potential_flood_pixel_count", "warnings")))
                row.update(pick(obs.get("quality") or {}, ("filters", "threshold", "landcover_breakdown")))
                row["settings"] = pick(obs.get("effective_settings") or {}, (
                    "band", "water_db", "drop_db", "threshold_method", "min_patch_area_m2", "speckle_filter"))
                item["observations"].append(row)
        else:
            meta = result.get("metadata") or {}
            item.update(pick(meta, ("analyzable_area_pct", "sensor")))
            item["scenes"] = {period: pick(scene, ("id", "date_utc", "cloud_cover_pct"))
                              for period, scene in (meta.get("scenes") or {}).items() if isinstance(scene, dict)}
        details[result["source"]] = item
    supabase.table("pipeline_runs").update({"source_details": details}).eq("id", run_id).execute()
