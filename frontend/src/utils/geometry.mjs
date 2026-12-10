import fast from "polygon-clipping";
import * as precise from "polyclip-ts";

// Keep the fast path for normal satellite masks; retry numerical failures with decimal arithmetic.
function operation(name, inputs) {
    try { return fast[name](...inputs); }
    catch (error) {
        console.warn("Geometry retry", name, error);
        try { return precise[name](...inputs); }
        catch (cause) { throw new Error("Contururile nu au putut fi suprapuse. Expunerea nu poate fi stabilită.", {cause}); }
    }
}
export const intersection = (...inputs) => operation("intersection",inputs);
export const union = (...inputs) => operation("union",inputs);
export const difference = (...inputs) => operation("difference",inputs);

export function polygons(geometry) {
    const parts = geometry?.type === "MultiPolygon" ? geometry.coordinates :
        geometry?.type === "Polygon" ? [geometry.coordinates] : null;
    if (!Array.isArray(parts) || !parts.length) throw new Error("Contur poligonal invalid.");
    return parts.map(part => {
        if (!Array.isArray(part) || !part.length) throw new Error("Poligon fără contur.");
        return part.map(ring => {
            const points = [];
            for (const point of ring) {
                if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) throw new Error("Coordonate invalide.");
                const last = points.at(-1);
                if (!last || point[0] !== last[0] || point[1] !== last[1]) points.push(point.slice(0,2));
            }
            const [a, b] = points;
            if (!b || !points.some(([x, y]) => (x-a[0])*(b[1]-a[1]) !== (y-a[1])*(b[0]-a[0]))) throw new Error("Contur degenerat.");
            if (points[0].some((v,i)=>v!==points.at(-1)[i])) points.push(points[0]);
            return points;
        });
    });
}
