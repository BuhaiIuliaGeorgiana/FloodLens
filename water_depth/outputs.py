import os
import json
import ee

def export_depth_geotiff(depth_image: ee.Image, aoi: ee.Geometry, filepath: str, scale: int = 10, crs: str = "EPSG:4326"):
    """Downloads estimated water depth raster as float32 GeoTIFF with NoData handling."""
    nodata_val = -9999.0
    export_img = depth_image.unmask(nodata_val).toFloat()
    
    url = export_img.getDownloadURL({
        'region': aoi,
        'scale': scale,
        'crs': crs,
        'format': 'GEO_TIFF'
    })
    import requests
    response = requests.get(url, stream=True)
    if response.status_code == 200:
        with open(filepath, 'wb') as f:
            for chunk in response.iter_content(chunk_size=1024*1024):
                f.write(chunk)
    else:
        raise RuntimeError(f"Failed to export depth raster: {response.text}")