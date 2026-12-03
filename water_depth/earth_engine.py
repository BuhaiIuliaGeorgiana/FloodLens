import ee
from typing import Optional

def init_earth_engine(project_id: Optional[str] = None) -> None:
    try:
        if project_id:
            ee.Initialize(project=project_id)
        else:
            ee.Initialize()
    except Exception:
        ee.Authenticate()
        if project_id:
            ee.Initialize(project=project_id)
        else:
            ee.Initialize()

def get_copernicus_dem(aoi: ee.Geometry) -> ee.Image:
    """
    Retrieves the Copernicus DEM GLO-30 (Digital Elevation Model) for the AOI.
    """
    dem = ee.ImageCollection("COPERNICUS/DEM/GLO30") \
            .filterBounds(aoi) \
            .select("DEM") \
            .mosaic() \
            .clip(aoi)
    return dem