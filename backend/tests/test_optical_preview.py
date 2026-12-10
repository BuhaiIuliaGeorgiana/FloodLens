import os
os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_SERVICE_ROLE_KEY", "test-key")

import numpy as np
from PIL import Image
import rasterio
from rasterio.transform import from_origin
from backend.sentinel_products import optical_preview


def test_water_overlay_preserves_nodata_and_dry_pixels(tmp_path):
    path = tmp_path / "mndwi.tif"
    with rasterio.open(path, "w", driver="GTiff", width=4, height=1, count=1, dtype="float32",
                       crs="EPSG:3857", transform=from_origin(2000, 1000, 10, 10), nodata=-9999) as dst:
        dst.write(np.array([[-9999, -0.5, 0, 0.8]], dtype="float32"), 1)
    index, bounds = optical_preview(path, "mndwi")
    water, same_bounds = optical_preview(path, "detected_water")
    assert np.asarray(Image.open(index))[0,1,:3].tolist() == [165,42,42]
    assert np.asarray(Image.open(index))[0,3,:3].tolist() == [0,0,255]
    assert same_bounds == bounds
    assert np.asarray(Image.open(index))[0,:,3].tolist() == [0,255,255,255]
    assert np.asarray(Image.open(water))[0,:,3].tolist() == [0,0,0,220]
