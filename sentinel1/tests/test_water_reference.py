"""Verificam sursele de apa, lipsurile si integrarea fara retea."""
import json
from pathlib import Path
import numpy as np
import pytest
import rasterio
from sentinel1 import earth_engine as backend
from sentinel1.water_reference import load_water_reference, derive_monthly_reference
from sentinel1.core import DEFAULTS, classify, make_grid
from sentinel1.outputs import export_water_reference
from sentinel1.pipeline import process_sentinel1
from sentinel1.tests.test_comparison import event, fake_access


def test_monthly_requires_twelve_observed_months():
    counts = np.array([[12, 12, 12, 11, 0, 12, 12, np.nan],
                       [0, 5, 12, 11, 0, 13, 1.5, 0]], dtype=float)
    result = derive_monthly_reference(counts)
    assert result[:3].tolist() == [1, 2, 3]
    assert np.isnan(result[3:]).all()


def test_fallback_only_fills_unknown_preserves_yearly_classes(monkeypatch):
    grid = {'inside': np.array([[True]*6 + [False]])}
    calls = []
    def download(event, grid, year, monthly=False):
        calls.append((year, monthly))
        if not monthly:
            return np.array([[[3, 1, 0, np.nan, 99, 0, 0]]]), {'source': 'native-yearly'}
        return np.array([[[12]*7], [[0, 12, 12, 0, 6, 0, 0]]]), {'source': 'native-monthly'}
    monkeypatch.setattr(backend, 'download_water_reference', download)
    result = load_water_reference({'event_start':'2020-09-14'}, grid, DEFAULTS)
    assert calls == [(2019, False), (2019, True)]
    assert result['values'][0, :6].tolist() == [3, 1, 3, 1, 2, 1]
    assert result['source'].tolist() == [[1, 1, 2, 2, 2, 2, 255]]
    assert result['report']['fallback_pixel_count'] == 4
    assert result['report']['yearly_native']['source'] == 'native-yearly'
    assert result['report']['combined_on_grid']['known_coverage_pct'] == 100


@pytest.mark.parametrize('fallback', [False, True])
def test_yearly_failure_and_incomplete_monthly_stay_unknown(monkeypatch, fallback):
    grid = {'inside': np.ones((1, 3), bool)}
    def download(event, grid, year, monthly=False):
        if not monthly:
            raise RuntimeError('yearly unavailable')
        return np.array([[[11, 0, 12]], [[11, 0, 12]]]), {}
    monkeypatch.setattr(backend, 'download_water_reference', download)
    result = load_water_reference({'event_start':'2024-10-29'}, grid,
                                  {**DEFAULTS, 'water_monthly_fallback':fallback})
    assert np.isnan(result['values'][0, :2]).all()
    assert result['report']['fallback_pixel_count'] == (1 if fallback else 0)
    assert 'yearly unavailable' in result['report']['errors'][0]
    stack = np.zeros((7, 1, 3)); stack[0] = -10; stack[1] = -20; stack[2] = 3
    stack[5] = result['values']
    partial, _ = classify(stack, grid['inside'], DEFAULTS)
    strict, _ = classify(stack, grid['inside'], {**DEFAULTS, 'missing_water_policy':'strict'})
    assert partial[0, :2].tolist() == [1, 1]
    assert strict[0, :2].tolist() == [255, 255]
    if fallback:
        assert partial[0, 2] == strict[0, 2] == 255


def test_water_disabled_does_not_download(monkeypatch):
    def fail(*args, **kwargs):
        pytest.fail('Should not download disabled water')
    monkeypatch.setattr(backend, 'download_water_reference', fail)
    result = load_water_reference({'event_start':'2024-10-29'}, {'inside':np.ones((1, 2), bool)},
                                  {**DEFAULTS, 'use_permanent_water':False})
    assert result['report']['status'] == 'not_requested'
    assert np.isnan(result['values']).all()


def test_full_yearly_coverage_avoids_fallback(monkeypatch):
    calls = []
    def download(event, grid, year, monthly=False):
        calls.append(monthly)
        return np.ones((1, 2, 2)), {}
    monkeypatch.setattr(backend, 'download_water_reference', download)
    result = load_water_reference({'event_start':'2024-10-29'}, {'inside':np.ones((2, 2), bool)}, DEFAULTS)
    assert calls == [False]
    assert result['report']['fallback_attempted'] is False


def test_water_exports_and_shared_band_flags(event, tmp_path, monkeypatch):
    fake_access(monkeypatch)
    calls = []
    def download(event, grid, year, monthly=False):
        calls.append(monthly)
        if not monthly:
            return np.zeros((1, *grid['inside'].shape)), {'test_native':True}
        array = np.zeros((2, *grid['inside'].shape)); array[0] = 12
        array[1, :, -3:] = 12
        return array, {'test_native':True}
    monkeypatch.setattr(backend, 'download_water_reference', download)
    result = process_sentinel1(event, str(tmp_path))
    assert result['status'] == 'partial'
    assert calls == [False, True]
    assert Path(result['water_diagnostics_path']).is_file()
    assert json.loads(Path(result['water_diagnostics_path']).read_text()) == result['water_reference']
    obs = result['observations'][0]
    from sentinel1.analysis import QUALITY_BITS
    grid = make_grid(event, DEFAULTS['max_pixels'])
    for band in ('VV', 'VH'):
        layer = next(l for l in obs['layers'] if l['layer_type']=='quality_flags' and l['band']==band)
        with rasterio.open(layer['local_path']) as src:
            assert np.all(src.read(1)[grid['inside']] & QUALITY_BITS['water_monthly_proxy'])
    layer = next(l for l in obs['layers'] if l['layer_type']=='water_reference_source')
    with rasterio.open(layer['local_path']) as src:
        assert src.transform == grid['transform']
        assert np.all(src.read(1)[grid['inside']] == 2)
        assert np.all(src.read(1)[~grid['inside']] == 255)


def test_both_auxiliary_failures_keep_radar(event, tmp_path, monkeypatch):
    fake_access(monkeypatch)
    def fail(*args, **kwargs):
        raise RuntimeError('reference access failed')
    monkeypatch.setattr(backend, 'download_water_reference', fail)
    result = process_sentinel1(event, str(tmp_path))
    obs = result['observations'][0]
    assert result['status'] == 'partial'
    assert obs['quality']['valid_pixel_count'] > 0
    assert obs['quality']['water_screened_valid_pixel_count'] == 0
    assert len(result['water_reference']['errors']) == 2


def test_monthly_graph_preserves_projection_and_exact_months(monkeypatch):
    import ee
    from ee.apitestcase import GetAlgorithms
    ee.Reset()
    monkeypatch.setattr(ee.data, '_install_cloud_api_resource', lambda:None)
    monkeypatch.setattr(ee.data, 'getAlgorithms', GetAlgorithms)
    ee.Initialize(None, '', project='offline-test')
    try:
        graph = backend.monthly_water_counts(2021).serialize()
        for month in range(1, 13):
            assert f'MonthlyHistory/2021_{month:02d}' in graph
        assert 'Image.setDefaultProjection' in graph
        assert 'observed_months' in graph and 'water_months' in graph
    finally:
        ee.Reset()


def test_invalid_event_returns_failed_not_exception(tmp_path):
    result = process_sentinel1(None, str(tmp_path))
    assert result['status'] == 'failed'
    assert 'dictionary' in result['reason']
