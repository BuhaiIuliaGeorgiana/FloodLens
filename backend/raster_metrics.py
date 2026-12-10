"""Areas for north-up metric or longitude/latitude analysis grids, in hectares."""
import hashlib
import numpy as np
from pyproj import CRS, Transformer


def row_areas(src):
    crs = CRS.from_user_input(src.crs)
    t = src.transform
    if crs.to_epsg() == 3857 and not t.b and not t.d:
        transform = Transformer.from_crs(crs, 4326, always_xy=True)
        geod = CRS.from_epsg(4326).get_geod()
        weights = []
        for i in range(src.height):
            corners = [transform.transform(*(t * point)) for point in [(0,i),(1,i),(1,i+1),(0,i+1)]]
            lon,lat = zip(*corners)
            weights.append(abs(geod.polygon_area_perimeter(lon,lat)[0])/10000)
        return np.array(weights)[:,None]
    if crs.is_projected:
        factor = crs.axis_info[0].unit_conversion_factor
        return np.full((src.height, 1), abs(t.a*t.e-t.b*t.d)*factor**2/10000)
    if crs.to_epsg() != 4326 or t.b or t.d:
        raise ValueError("Grila nu permite calculul suprafețelor.")
    geod = crs.get_geod()
    rows = []
    for i in range(src.height):
        x, y = t*(0,i)
        rows.append(abs(geod.polygon_area_perimeter([x,x+t.a,x+t.a,x],[y,y,y+t.e,y+t.e])[0])/10000)
    return np.array(rows)[:,None]


def depth_summary(src):
    data = src.read(1, masked=True).filled(np.nan)
    valid = np.isfinite(data) & (data > 0.01)
    if not valid.any():
        return None
    values = data[valid]
    weights = np.broadcast_to(row_areas(src), data.shape)[valid]
    order = np.argsort(values)
    cumulative = weights[order].cumsum()
    total = weights.sum()
    bins = [0,.25,.5,1,1.5,2,3,np.inf]
    # Intervals are open on the left and closed on the right.
    areas = np.bincount(np.searchsorted(bins[1:],values,side="left"), weights, minlength=7)
    footprint = hashlib.sha256()
    footprint.update(str((src.crs,src.shape,tuple(src.transform))).encode())
    footprint.update(np.packbits(valid).tobytes())
    missing = src.tags().get("flood_without_depth_ha")
    return dict(footprint=footprint.hexdigest(), flooded_without_depth_ha=float(missing) if missing is not None else None, valid_ha=float(total), min_m=float(values.min()), max_m=float(values.max()),
                mean_m=float(np.average(values,weights=weights)),
                median_m=float(values[order[np.searchsorted(cumulative,total/2)]]), areas_ha=areas.tolist())


def optical_change(before, during):
    if (before.crs,before.shape,before.transform) != (during.crs,during.shape,during.transform):
        return None
    a,b = [src.read(1,masked=True).filled(np.nan) for src in (before,during)]
    valid_a,valid_b = [(v >= -1) & (v <= 1) for v in (a,b)]
    common = valid_a & valid_b
    weights = row_areas(before)
    def ha(mask):
        return float((mask.sum(axis=1,keepdims=True)*weights).sum())
    wet_a,wet_b = a>.1,b>.1
    return dict(common_ha=ha(common), before_valid_ha=ha(valid_a), during_valid_ha=ha(valid_b),
                before_water_ha=ha(common & wet_a), during_water_ha=ha(common & wet_b),
                gained_ha=ha(common & ~wet_a & wet_b),persistent_ha=ha(common & wet_a & wet_b),
                receded_ha=ha(common & wet_a & ~wet_b))
