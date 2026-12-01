"""Măști mici construite manual: știm exact ce pixel intră în fiecare categorie."""
import numpy as np
import pytest
import rasterio
from rasterio.transform import Affine

from backend import evolution as ev

M = ev.MISSING
UTM = "EPSG:32635"
T = Affine(10, 0, 500_000, 0, -10, 5_000_000)


def test_comparison_table_pixel_by_pixel():
    first = np.array([[0, 0, 1, 1, M, 0, M]], dtype="uint8")
    second = np.array([[0, 1, 1, 0, 1, M, M]], dtype="uint8")
    result = ev.compare(first, second)
    assert result.tolist() == [[ev.BOTH_DRY, ev.NEW, ev.PERSISTENT, ev.RECEDED,
                                ev.UNAVAILABLE, ev.UNAVAILABLE, ev.UNAVAILABLE]]


def test_areas_in_hectares_for_10m_pixels():
    first = np.array([[0, 1, 1], [1, M, 0]], dtype="uint8")
    second = np.array([[1, 1, 0], [1, 0, 0]], dtype="uint8")
    areas = ev.areas_ha(ev.compare(first, second), T)
    # Un pixel de 10 m are 0,01 ha.
    assert areas == {"new": 0.01, "persistent": 0.02, "receded": 0.01,
                     "no_detection_both": 0.01, "unavailable": 0.01}


def test_outside_event_zone_is_not_counted():
    first = np.zeros((2, 2), dtype="uint8")
    second = np.ones((2, 2), dtype="uint8")
    inside = np.array([[True, False], [True, True]])
    result = ev.compare(first, second, inside)
    assert result[0, 1] == ev.OUTSIDE
    assert ev.areas_ha(result, T)["new"] == 0.03


def test_align_shifted_grids_without_resampling():
    a = np.array([[0, 1], [1, 1]], dtype="uint8")
    b = np.array([[1, 0], [0, 0]], dtype="uint8")
    # A doua mască începe cu un pixel la dreapta și unul mai jos.
    t2 = T @ Affine.translation(1, 1)
    out_a, out_b, transform, _ = ev.align((a, T, UTM), (b, t2, UTM))
    assert transform == T
    assert out_a.tolist() == [[0, 1, M], [1, 1, M], [M, M, M]]
    assert out_b.tolist() == [[M, M, M], [M, 1, 0], [M, 0, 0]]
    result = ev.compare(out_a, out_b)
    assert result[1, 1] == ev.PERSISTENT
    assert result[0, 0] == ev.UNAVAILABLE


@pytest.mark.parametrize("t2, crs, message", [
    (Affine(20, 0, 500_000, 0, -20, 5_000_000), UTM, "rezoluții"),
    (Affine(10, 0, 500_005, 0, -10, 5_000_000), UTM, "aliniate"),
    (T, "EPSG:32634", "sisteme"),
    (Affine(0.0001, 0, 26, 0, -0.0001, 45), "EPSG:4326", "sisteme"),
])
def test_grid_mismatch_is_rejected(t2, crs, message):
    mask = np.zeros((2, 2), dtype="uint8")
    with pytest.raises(ev.GridMismatch, match=message):
        ev.align((mask, T, UTM), (mask, t2, crs))


def test_run_comparison_writes_layer_and_preview(tmp_path):
    paths = []
    for name, data in (("a", [[0, 1], [1, M]]), ("b", [[1, 1], [0, 0]])):
        path = tmp_path / f"{name}.tif"
        with rasterio.open(path, "w", driver="GTiff", width=2, height=2, count=1, dtype="uint8",
                           crs=UTM, transform=T, nodata=255) as dst:
            dst.write(np.array(data, dtype="uint8"), 1)
        paths.append(path)
    result = ev.run_comparison(*paths, aoi=None, folder=tmp_path / "out", tags={"event_id": "e1"})
    assert result["areas_ha"] == {"new": 0.01, "persistent": 0.01, "receded": 0.01,
                                  "no_detection_both": 0.0, "unavailable": 0.01}
    with rasterio.open(result["tif"]) as src:
        assert src.read(1).tolist() == [[ev.NEW, ev.PERSISTENT], [ev.RECEDED, ev.UNAVAILABLE]]
        assert src.tags()["event_id"] == "e1"
    assert result["png"].exists()
    west, south, east, north = result["bounds"]
    assert -180 <= west < east <= 180 and -90 <= south < north <= 90


def test_invalid_mask_values_are_rejected(tmp_path):
    path = tmp_path / "bad.tif"
    with rasterio.open(path, "w", driver="GTiff", width=1, height=1, count=1, dtype="uint8",
                       crs=UTM, transform=T) as dst:
        dst.write(np.array([[7]], dtype="uint8"), 1)
    with pytest.raises(ValueError):
        ev.read_mask(path)


def _tagged_mask(path, **tags):
    with rasterio.open(path, "w", driver="GTiff", width=1, height=1, count=1, dtype="uint8",
                       crs=UTM, transform=T, nodata=255) as dst:
        dst.write(np.zeros((1, 1), dtype="uint8"), 1)
        dst.update_tags(**tags)
    return path


def test_geometry_flags_different_tracks_and_directions(tmp_path):
    morning = ev.acquisition_geometry(_tagged_mask(tmp_path / "a.tif", relative_orbit="109", orbit_direction="DESCENDING"))
    other_track = ev.acquisition_geometry(_tagged_mask(tmp_path / "b.tif", relative_orbit="36", orbit_direction="DESCENDING"))
    evening = ev.acquisition_geometry(_tagged_mask(tmp_path / "c.tif", relative_orbit="58", orbit_direction="ASCENDING"))
    assert morning == {"relative_orbit": 109, "direction": "DESCENDING", "platform": None}
    same_direction = ev.compare_geometry(morning, other_track)
    assert (same_direction["same_direction"], same_direction["same_track"]) == (True, False)
    assert ev.compare_geometry(morning, evening)["same_direction"] is False
    assert ev.compare_geometry(morning, morning)["same_track"] is True


def test_geometry_is_unknown_for_masks_without_tags(tmp_path):
    old = ev.acquisition_geometry(_tagged_mask(tmp_path / "old.tif"))
    new = ev.acquisition_geometry(_tagged_mask(tmp_path / "new.tif", relative_orbit="109", orbit_direction="DESCENDING"))
    result = ev.compare_geometry(old, new)
    assert result["same_direction"] is None and result["same_track"] is None
