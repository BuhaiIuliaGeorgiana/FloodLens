from pathlib import Path

import numpy as np
import rasterio
import requests

from sentinel1.earth_engine import NODATA, download_stack


def export_depth_geotiff(depth_image, aoi, filepath, scale=10, crs="EPSG:4326", *, grid=None, tags=None, flood_mask=None):
    """Write float32 metres atomically. Return False when there are no positive estimates."""
    path = Path(filepath)
    temporary = path.with_suffix(".tmp.tif")
    image = depth_image.unmask(NODATA).toFloat()
    try:
        if grid is not None:
            if flood_mask is not None:
                image = image.addBands(flood_mask.unmask(NODATA).toFloat().rename("source_flood"))
            stack = download_stack(image, grid, band_count=2 if flood_mask is not None else 1)
            values = stack[0]
            valid = grid["inside"] & np.isfinite(values) & (values > 0.01)
            if not valid.any():
                return False
            values[~valid] = NODATA
            with rasterio.open(temporary, "w", driver="GTiff", count=1, dtype="float32",
                               width=grid["width"], height=grid["height"], transform=grid["transform"],
                               crs=grid["crs"], nodata=NODATA, compress="deflate") as dst:
                dst.write(values, 1)
                dst.set_band_unit(1, "m")
                if tags:
                    dst.update_tags(**tags)
                if flood_mask is not None:
                    from backend.raster_metrics import row_areas
                    mask = stack[1]
                    known = grid["inside"] & ((mask == 0) | (mask == 1))
                    if known.any():
                        missing = known & (mask == 1) & ~valid
                        dst.update_tags(flood_without_depth_ha=float((missing.sum(axis=1,keepdims=True)*row_areas(dst)).sum()))
        else:
            # Standalone callers can specify their own resolution and CRS.
            url = image.getDownloadURL(dict(region=aoi, scale=scale, crs=crs, format="GEO_TIFF"))
            with requests.get(url, stream=True, timeout=(30, 180)) as response:
                response.raise_for_status()
                with temporary.open("wb") as stream:
                    for chunk in response.iter_content(1024 * 1024):
                        stream.write(chunk)
            with rasterio.open(temporary, "r+") as dst:
                dst.nodata = NODATA
                dst.set_band_unit(1, "m")
                if tags:
                    dst.update_tags(**tags)
                if not any((dst.read(1, window=window, masked=True) > 0.01).any()
                           for _, window in dst.block_windows(1)):
                    return False
        temporary.replace(path)
        return True
    finally:
        temporary.unlink(missing_ok=True)
