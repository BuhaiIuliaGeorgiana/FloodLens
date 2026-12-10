from pathlib import Path

import ee

from sentinel1.core import DEFAULTS, make_grid
from sentinel1.outputs import write_json
from .core import calculate_fine_water_depth, estimate_continuous_wsl
from .earth_engine import get_copernicus_dem, init_earth_engine
from .outputs import export_depth_geotiff


def process_water_depth(event, flood_mask_ee_image, output_dir):
    """Estimate depth for the selected flood mask and describe the local raster."""
    folder = Path(output_dir)
    folder.mkdir(parents=True, exist_ok=True)
    result = {
        "source": "water_depth", "status": "NO_DATA", "files": {},
        "is_experimental": True, "validated": False, "dem_source": "Copernicus DEM GLO-30",
        "method": "Boundary median with local lower-quartile fallback",
        "legend": {"unit": "meters", "color_stops": [
            {"depth_m": 0, "color": "#64c8ff"}, {"depth_m": 3, "color": "#0000ff"}]},
    }
    provenance = {key: value for key, value in (event.get("mask_observation") or {}).items()
                  if key in {"mask_source", "observation_id", "acquired_at"} and value}
    result["mask_observation"] = provenance
    if flood_mask_ee_image is None:
        result["message"] = "Nu există o mască Sentinel de inundație disponibilă."
    else:
        if not event.get("earth_engine_initialized"):
            init_earth_engine(event.get("project_id"))
        if "aoi" in event:
            aoi = ee.Geometry(event["aoi"], proj="EPSG:4326", geodesic=False)
        elif event.get("geometry_type") == "BBOX":
            aoi = ee.Geometry.Rectangle(event["geometry"])
        else:
            aoi = ee.Geometry({"type": event.get("geometry_type", "Polygon"),
                               "coordinates": event["geometry"]})
        grid = None
        if "grid" in event:
            limit = event.get("sentinel1", {}).get("max_pixels", DEFAULTS["max_pixels"])
            grid = make_grid(event, limit)
        scale = event["grid"]["resolution"] if grid else event.get("scale", 10)
        crs = grid["crs"] if grid else event.get("crs", "EPSG:4326")
        mask = flood_mask_ee_image.eq(1)
        dem = get_copernicus_dem(aoi)
        if grid:
            # Give pixel-based morphology a metric working grid on both sensors.
            projection = dict(crs=crs, crsTransform=list(grid["transform"])[:6])
            mask = mask.reproject(**projection)
            dem = dem.reproject(**projection)
        surface = estimate_continuous_wsl(mask, dem, aoi, scale=scale)
        depth = calculate_fine_water_depth(surface, dem, mask)
        path = folder / "water_depth_m.tif"
        if export_depth_geotiff(depth.clip(aoi), aoi, path, scale, crs, grid=grid, tags=provenance, flood_mask=mask):
            result.update(status="SUCCESS", files={"water_depth_geotiff": str(path)})
        else:
            result["message"] = "Masca și modelul de elevație nu au produs estimări valide peste 1 cm."
    write_json(folder / "summary_depth.json", result)
    return result
