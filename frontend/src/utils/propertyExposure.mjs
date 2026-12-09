import clip from "polygon-clipping";
import { area } from "@turf/area";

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
    return assessProperty(property, coverage, flood).status;
}

const hectares = coordinates => area({type: "MultiPolygon", coordinates}) / 10000;
export const ha = value => new Intl.NumberFormat("ro-RO", {maximumFractionDigits: 3}).format(value) + " ha";

export function assessProperty(property, coverage, flood) {
    if (!property.location_verified || property.longitude == null || property.latitude == null)
        return {status: "Localizare de verificat", reason: "Confirmă poziția sau conturul în pagina Clienți."};
    if (!property.boundary_geojson) {
        const point = [property.longitude, property.latitude];
        if (!coverage.some(p => inPolygon(point, p))) return {status: "Date insuficiente", reason: "Punctul este în afara acoperirii valide la această dată."};
        const detected = flood.some(p => inPolygon(point, p));
        return {status: detected ? "Potențial afectată" : "Fără detecție", reason: detected ? "Punctul se află în extinderea detectată." : "Punct analizat, fără apă detectată la această dată."};
    }
    const parcel = property.boundary_geojson.coordinates;
    const valid = coverage.length ? clip.intersection(parcel, coverage) : [];
    const wet = valid.length && flood.length ? clip.intersection(valid, flood) : [];
    const unknown = valid.length ? clip.difference(parcel, valid) : [parcel];
    const totalHa = hectares([parcel]);
    const validHa = Math.min(totalHa, hectares(valid));
    const wetHa = Math.min(validHa, hectares(wet));
    const unknownHa = Math.max(0, totalHa - validHa);
    const status = wetHa > 0 ? "Potențial afectată" : validHa === 0 || unknownHa > totalHa * 1e-8 ? "Date insuficiente" : "Fără detecție";
    return {status, totalHa, validHa, wetHa, unknownHa, valid, wet, unknown,
        reason: `Din ${ha(totalHa)}, ${ha(validHa)} au acoperire validă, ${ha(wetHa)} au apă detectată și ${ha(unknownHa)} rămân neobservate.`};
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

export function dailySearchExposure(property, daily) {
    if (!property || !daily?.observations?.length) return {status: "no_data"};
    try {
        const result = assessProperty(property, daily.coverage, daily.flood);
        const statuses = {"Potențial afectată":"affected", "Fără detecție":"not_affected"};
        return {status: statuses[result.status] ?? "no_data", flooded_ha: result.wetHa, analysed_ha: result.validHa};
    } catch {
        return {status: "no_data"};
    }
}
