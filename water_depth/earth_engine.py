import os

import ee
import google.auth


def init_earth_engine(project_id=None):
    """Use the same application credentials as the Render backend."""
    credentials, default_project = google.auth.default(
        scopes=["https://www.googleapis.com/auth/earthengine"]
    )
    ee.Initialize(credentials=credentials, project=project_id or os.getenv("EE_PROJECT") or default_project)


def get_copernicus_dem(aoi):
    tiles = ee.ImageCollection("COPERNICUS/DEM/GLO30").filterBounds(aoi).select("DEM")
    return tiles.mosaic().setDefaultProjection(tiles.first().projection()).clip(aoi)
