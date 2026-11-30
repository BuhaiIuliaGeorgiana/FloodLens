"""Testele locale nu folosesc autentificarea sau reteaua Earth Engine."""
import numpy as np
import pytest
from sentinel1 import earth_engine as backend


@pytest.fixture(autouse=True)
def offline_water(monkeypatch):
    def download(event, grid, year, monthly=False):
        data = np.ones((2 if monthly else 1, *grid['inside'].shape), dtype='float32')
        if monthly:
            data[0] = 12
            data[1] = 0
        return data, {'test_source': True}
    monkeypatch.setattr(backend, 'download_water_reference', download)
