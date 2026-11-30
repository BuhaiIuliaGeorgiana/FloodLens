// GeoJSON folosește ordinea longitudine, latitudine.
function ringPosition([x, y], ring) {
    let inside = false;
    for (let i = 1; i < ring.length; i++) {
        const [ax, ay] = ring[i - 1];
        const [bx, by] = ring[i];
        const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
        if (Math.abs(cross) < 1e-12 && x >= Math.min(ax, bx) && x <= Math.max(ax, bx)
            && y >= Math.min(ay, by) && y <= Math.max(ay, by)) return 0;
        if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
    }
    return inside ? 1 : -1;
}

function inPolygon(point, [outer, ...holes]) {
    return ringPosition(point, outer) >= 0 && !holes.some(hole => ringPosition(point, hole) === 1);
}

export function polygonsOf(data) {
    if (data?.type !== "FeatureCollection" || !Array.isArray(data.features)) throw new Error("Strat GeoJSON invalid.");
    return data.features.flatMap(({ geometry }) => {
        const polygons = geometry?.type === "Polygon" ? [geometry.coordinates]
            : geometry?.type === "MultiPolygon" ? geometry.coordinates : null;
        if (!Array.isArray(polygons) || !polygons.every(polygon => Array.isArray(polygon) && polygon.length &&
            polygon.every(ring => Array.isArray(ring) && ring.length >= 4 && ring.every(point =>
                Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]))))) {
            throw new Error("Stratul trebuie să conțină poligoane GeoJSON valide.");
        }
        return polygons;
    });
}

export function classifyProperty(property, coverage, flood) {
    if (!property.location_verified || property.longitude == null || property.latitude == null) return "Localizare de verificat";
    const point = [property.longitude, property.latitude];
    if (!coverage.some(polygon => inPolygon(point, polygon))) return "Date insuficiente";
    return flood.some(polygon => inPolygon(point, polygon)) ? "Potențial afectată" : "Fără detecție";
}

export function observationPairs(layers) {
    const groups = new Map();
    for (const layer of layers) {
        if (!layer.observation_id || !layer.acquired_at || layer.status !== "available" || !layer.storage_path
            || layer.kind !== "geojson" || !["flood_extent", "valid_coverage"].includes(layer.layer_type)) continue;
        const key = JSON.stringify([layer.source, layer.observation_id, layer.acquired_at, layer.run_id]);
        if (!groups.has(key)) groups.set(key, { key, ...layer, parts: {} });
        const parts = groups.get(key).parts;
        (parts[layer.layer_type] ??= []).push(layer);
    }
    return [...groups.values()].filter(row => row.parts.flood_extent?.length === 1 && row.parts.valid_coverage?.length === 1)
        .sort((a, b) => b.acquired_at.localeCompare(a.acquired_at));
}
