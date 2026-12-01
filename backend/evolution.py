"""Evoluția inundației între două observații ale aceluiași eveniment.

Măștile de intrare folosesc codificarea Sentinel-1:
0 = fără detecție, 1 = inundație posibilă, 255 = date lipsă / exclus.
Comparăm doar pixelii valizi la ambele date, pe aceeași grilă, fără reeșantionare.
"""
import json
from pathlib import Path

import numpy as np
import rasterio
from PIL import Image
from rasterio.crs import CRS
from rasterio.features import geometry_mask
from rasterio.transform import Affine, array_bounds, from_bounds
from rasterio.warp import Resampling, reproject, transform_bounds, transform_geom

NO_DETECTION, FLOOD, MISSING = 0, 1, 255

# Codurile stratului comparativ.
BOTH_DRY, NEW, PERSISTENT, RECEDED, UNAVAILABLE, OUTSIDE = 0, 1, 2, 3, 4, 255
CATEGORIES = {
    NEW: ("new", "Nou detectată"),
    PERSISTENT: ("persistent", "Persistentă"),
    RECEDED: ("receded", "Nu mai este detectată"),
    BOTH_DRY: ("no_detection_both", "Fără detecție la ambele date"),
    UNAVAILABLE: ("unavailable", "Comparație indisponibilă (date insuficiente)"),
}
COLORS = {
    NEW: (214, 40, 40, 200),
    PERSISTENT: (29, 78, 216, 200),
    RECEDED: (42, 157, 143, 200),
    # Aproape transparent, ca schimbările și harta de fundal să rămână vizibile.
    BOTH_DRY: (250, 240, 200, 30),
    UNAVAILABLE: (107, 114, 128, 150),
}


def acquisition_geometry(path):
    """Orbita relativă și direcția trecerii, din tag-urile măștii; None pentru măștile vechi."""
    with rasterio.open(path) as src:
        tags = src.tags()
    orbit, direction = tags.get("relative_orbit"), tags.get("orbit_direction")
    return {"relative_orbit": int(orbit) if orbit and orbit.isdigit() else None,
            "direction": direction.upper() if direction else None,
            "platform": tags.get("platform")}


def compare_geometry(first, second):
    """same_direction / same_track sunt None când geometria nu este cunoscută la ambele observații."""
    def same(key):
        if first[key] is None or second[key] is None:
            return None
        return first[key] == second[key]
    return {"first": first, "second": second,
            "same_direction": same("direction"), "same_track": same("relative_orbit")}


class GridMismatch(ValueError):
    """Măștile nu pot fi comparate pixel cu pixel fără reeșantionare."""


def read_mask(path):
    with rasterio.open(path) as src:
        if src.count != 1:
            raise ValueError("Masca trebuie să aibă o singură bandă.")
        if src.width * src.height > 5_000_000:
            raise GridMismatch("Masca depășește limita de 5 milioane de pixeli.")
        data = src.read(1)
        nodata = src.nodata
        crs, transform = src.crs, src.transform
    if nodata is not None and nodata != MISSING:
        data = np.where(data == nodata, MISSING, data)
    if not np.isin(data, [NO_DETECTION, FLOOD, MISSING]).all():
        raise ValueError("Masca trebuie să conțină doar 0, 1 sau 255.")
    return data.astype("uint8"), transform, crs


def _check_grid(first, second, tolerance=1e-6):
    (_, t1, crs1), (_, t2, crs2) = first, second
    if crs1 is None or crs2 is None or CRS.from_user_input(crs1) != CRS.from_user_input(crs2):
        raise GridMismatch("Măștile au sisteme de coordonate diferite.")
    crs = CRS.from_user_input(crs1)
    if not crs.is_projected or crs.linear_units_factor[1] != 1:
        raise GridMismatch("Grila trebuie să fie proiectată, în metri.")
    if t1.b or t1.d or t2.b or t2.d:
        raise GridMismatch("Grilele rotite nu sunt acceptate.")
    if abs(t1.a - t2.a) > tolerance or abs(t1.e - t2.e) > tolerance:
        raise GridMismatch("Măștile au rezoluții diferite.")
    for offset, size in ((t2.c - t1.c, t1.a), (t2.f - t1.f, t1.e)):
        steps = offset / size
        if abs(steps - round(steps)) > tolerance:
            raise GridMismatch("Grilele nu sunt aliniate pe aceleași margini de pixel.")
    return crs


def align(first, second):
    """Așază ambele măști pe reuniunea extinderilor; în afara unei măști valoarea este 255."""
    crs = _check_grid(first, second)
    (a, t1, _), (b, t2, _) = first, second
    # Offset-ul celei de-a doua măști, în pixeli, față de prima.
    col = round((t2.c - t1.c) / t1.a)
    row = round((t2.f - t1.f) / t1.e)
    top, left = min(0, row), min(0, col)
    bottom = max(a.shape[0], row + b.shape[0])
    right = max(a.shape[1], col + b.shape[1])
    shape = (bottom - top, right - left)
    if shape[0] * shape[1] > 5_000_000:
        raise GridMismatch("Grila comună depășește limita de 5 milioane de pixeli.")
    out_a = np.full(shape, MISSING, dtype="uint8")
    out_b = np.full(shape, MISSING, dtype="uint8")
    out_a[-top:-top + a.shape[0], -left:-left + a.shape[1]] = a
    out_b[row - top:row - top + b.shape[0], col - left:col - left + b.shape[1]] = b
    transform = t1 * Affine.translation(left, top)
    return out_a, out_b, transform, crs


def compare(first, second, inside=None):
    """Tabelul de comparație aplicat pixel cu pixel."""
    first, second = np.asarray(first), np.asarray(second)
    if first.shape != second.shape:
        raise GridMismatch("Măștile au dimensiuni diferite.")
    result = np.full(first.shape, UNAVAILABLE, dtype="uint8")
    valid = (first != MISSING) & (second != MISSING)
    result[valid & (first == NO_DETECTION) & (second == NO_DETECTION)] = BOTH_DRY
    result[valid & (first == NO_DETECTION) & (second == FLOOD)] = NEW
    result[valid & (first == FLOOD) & (second == FLOOD)] = PERSISTENT
    result[valid & (first == FLOOD) & (second == NO_DETECTION)] = RECEDED
    if inside is not None:
        result[~inside] = OUTSIDE
    return result


def areas_ha(categories, transform):
    pixel_ha = abs(transform.a * transform.e) / 10_000
    return {key: round(float(np.count_nonzero(categories == code) * pixel_ha), 2)
            for code, (key, _) in CATEGORIES.items()}


def aoi_inside(aoi, shape, transform, crs):
    """Pixelii cu centrul în zona evenimentului, ca în pipeline-ul Sentinel-1."""
    projected = transform_geom("EPSG:4326", crs, aoi)
    return geometry_mask([projected], shape, transform, invert=True)


def write_outputs(categories, transform, crs, folder, tags):
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    tif = folder / "flood_evolution.tif"
    with rasterio.open(tif, "w", driver="GTiff", width=categories.shape[1], height=categories.shape[0],
                       count=1, dtype="uint8", crs=crs, transform=transform,
                       nodata=OUTSIDE, compress="deflate") as dst:
        dst.write(categories, 1)
        dst.update_tags(classes=json.dumps({str(code): key for code, (key, _) in CATEGORIES.items()}),
                        **{k: str(v) for k, v in tags.items()})
    png, bounds = _preview(categories, transform, crs, folder / "flood_evolution.png")
    return tif, png, bounds


def _preview(categories, transform, crs, path):
    # PNG în Web Mercator; marginile se întorc în longitudine/latitudine.
    height, width = categories.shape
    bounds = transform_bounds(crs, "EPSG:3857", *array_bounds(height, width, transform), densify_pts=21)
    x0, y0, x1, y1 = bounds
    scale = max(x1 - x0, y1 - y0) / 1400
    out_w, out_h = max(1, round((x1 - x0) / scale)), max(1, round((y1 - y0) / scale))
    dest = np.full((out_h, out_w), OUTSIDE, dtype="uint8")
    reproject(categories, dest, src_transform=transform, src_crs=crs, src_nodata=OUTSIDE,
              dst_transform=from_bounds(*bounds, out_w, out_h), dst_crs="EPSG:3857",
              dst_nodata=OUTSIDE, resampling=Resampling.nearest)
    rgba = np.zeros((out_h, out_w, 4), dtype="uint8")
    for code, color in COLORS.items():
        rgba[dest == code] = color
    Image.fromarray(rgba).save(path)
    return path, list(transform_bounds("EPSG:3857", "EPSG:4326", *bounds))


def run_comparison(first_path, second_path, aoi, folder, tags):
    first = read_mask(first_path)
    second = read_mask(second_path)
    a, b, transform, crs = align(first, second)
    inside = aoi_inside(aoi, a.shape, transform, crs) if aoi else None
    categories = compare(a, b, inside)
    tif, png, bounds = write_outputs(categories, transform, crs, folder, tags)
    return {
        "areas_ha": areas_ha(categories, transform),
        "grid": {"crs": crs.to_string(), "resolution_m": abs(transform.a),
                 "width": categories.shape[1], "height": categories.shape[0]},
        "acquisition": compare_geometry(acquisition_geometry(first_path), acquisition_geometry(second_path)),
        "tif": tif, "png": png, "bounds": bounds,
    }
