import numpy as np
from rasterio.io import MemoryFile
from rasterio.transform import from_origin
from backend.raster_metrics import depth_summary,optical_change
from contextlib import contextmanager


@contextmanager
def grid(values, x=1000):
    with MemoryFile() as f, f.open(driver="GTiff",width=len(values),height=1,count=1,dtype="float32",
                                   crs="EPSG:32635",transform=from_origin(x,1000,10,10),nodata=-9999) as src:
        src.write(np.array([values],dtype="float32"),1)
        yield src


def test_depth_bins_weight_and_nodata():
    with grid([-9999,0,.25,.5,1,1.5,2,3,4]) as src:
        d=depth_summary(src)
        np.testing.assert_allclose(d["areas_ha"],[.01]*7)
        assert np.isclose(d["valid_ha"],.07)
        assert d["median_m"] == 1.5


def test_water_only_on_common_grid():
    with grid([.4,.4,0,-9999]) as a, grid([.4,0,.5,.5]) as b:
        d=optical_change(a,b)
        assert np.isclose(d["common_ha"],.03)
        for k in ["gained_ha","receded_ha","persistent_ha"]: assert np.isclose(d[k],.01)
    with grid([.4]) as a,grid([0],2000) as b: assert optical_change(a,b) is None
