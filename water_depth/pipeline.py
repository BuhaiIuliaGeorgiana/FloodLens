import os
import json
import ee
from typing import Dict, Any, Optional

from .earth_engine import init_earth_engine, get_copernicus_dem
from .core import estimate_continuous_wsl, calculate_fine_water_depth
from .outputs import export_depth_geotiff

def process_water_depth(
    event: Dict[str, Any], 
    flood_mask_ee_image: Optional[ee.Image], 
    output_dir: str
) -> Dict[str, Any]:
    """
    High-Resolution Experimental Water Depth Pipeline.
    
    Called by backend/orchestrator.py after a Sentinel-1 or Sentinel-2 run.
    """
    os.makedirs(output_dir, exist_ok=True)
    summary_path = os.path.join(output_dir, "summary_depth.json")
    
    init_earth_engine(event.get("project_id"))
    
    coords = event["geometry"]
    aoi = ee.Geometry.Rectangle(coords) if event.get("geometry_type") == "BBOX" else ee.Geometry.Polygon(coords)
    scale = event.get("scale", 10)
    crs = event.get("crs", "EPSG:4326")
    
    if flood_mask_ee_image is None:
        payload = {
            "status": "NO_DATA",
            "is_experimental": True,
            "validated": False,
            "message": "No valid flood mask provided for depth estimation.",
            "files": {}
        }
        with open(summary_path, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
        return payload

    # 1. Load Elevation & Compute Continuous Depth
    dem = get_copernicus_dem(aoi)
    wsl = estimate_continuous_wsl(flood_mask_ee_image, dem, aoi, scale=scale)
    depth = calculate_fine_water_depth(wsl, dem, flood_mask_ee_image)
    
    # 2. Save GeoTIFF
    depth_tif_path = os.path.join(output_dir, "water_depth_m.tif")
    export_depth_geotiff(depth.clip(aoi), aoi, depth_tif_path, scale=scale, crs=crs)
    
    # 3. Build Detailed Payload for Backend Exporter
    payload = {
        "status": "SUCCESS",
        "is_experimental": True,
        "validated": False,
        "method": "FLEXTH-Continuous (Median-Smoothed WSE Boundary Interpolation)",
        "dem_source": "Copernicus DEM GLO-30",
        "precision": "Continuous float32 (meters)",
        "limitations": [
            "Copernicus DEM includes canopy and roof structures (DSM), which can create localized artifacts.",
            "Estimates assume localized water level continuity along boundaries."
        ],
        "legend": {
            "unit": "meters",
            "type": "continuous",
            "color_stops": [
                {"depth_m": 0.05, "color": "#E0F7FA", "label": "5 cm"},
                {"depth_m": 0.20, "color": "#80DEEA", "label": "20 cm"},
                {"depth_m": 0.50, "color": "#26C6DA", "label": "50 cm"},
                {"depth_m": 1.00, "color": "#0097A7", "label": "1.00 m"},
                {"depth_m": 1.50, "color": "#1976D2", "label": "1.50 m"},
                {"depth_m": 2.50, "color": "#0D47A1", "label": "2.50 m"},
                {"depth_m": 4.00, "color": "#4A148C", "label": "> 4.00 m"}
            ]
        },
        "files": {
            "water_depth_geotiff": depth_tif_path
        }
    }

    with open(summary_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)

    return payload