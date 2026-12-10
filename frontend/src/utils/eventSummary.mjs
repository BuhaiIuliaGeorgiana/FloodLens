import { area } from "@turf/area";
import { union, intersection, difference, polygons } from "./geometry.mjs";
import { observationPairs, assessProperty } from "./propertyExposure.mjs";

export const hectares = (coords) => area({ type: "MultiPolygon", coordinates: coords }) / 10000;
const join = (a, b) => (a.length && b.length ? union(a, b) : a.length ? a : b);
export async function eventSummary(event, run, properties, load) {
    const boundary = polygons(event.aoi_geojson),
        rows = [],
        bySource = {},
        layers = event.event_layers.filter((l) => l.run_id === run.id);
    let valid = [],
        wet = [];
    const previousBySource = new Map();
    const propertyHistory = new Map();
    const geometryKeys = new Map(
        (run.source_details?.sentinel1?.observations ?? []).map((o) => {
            const c = o.comparison;
            return [
                o.observation_id,
                c?.relative_orbit != null && c.direction && c.mode
                    ? JSON.stringify([c.mode, c.relative_orbit, c.direction])
                    : null,
            ];
        }),
    );
    for (const obs of observationPairs(layers).reverse()) {
        const row = { ...obs };
        try {
            const [coverage, flood] = await Promise.all([
                load(obs.parts.valid_coverage[0]),
                load(obs.parts.flood_extent[0]),
            ]);
            const c = coverage.length ? intersection(boundary, coverage) : [];
            const f = c.length && flood.length ? intersection(c, flood) : [];
            const nextValid = join(valid, c),
                nextWet = join(wet, f);
            row.validHa = hectares(c);
            row.wetHa = hectares(f);
            const previous = previousBySource.get(obs.source);
            const compatible =
                obs.source !== "sentinel1" ||
                (geometryKeys.get(obs.observation_id) &&
                    geometryKeys.get(obs.observation_id) === geometryKeys.get(previous?.id));
            if (compatible && previous?.source === obs.source && c.length && previous.c.length) {
                const common = intersection(previous.c, c);
                if (common.length) {
                    const a = previous.f.length ? intersection(common, previous.f) : [],
                        b = f.length ? intersection(common, f) : [];
                    const both = a.length && b.length ? intersection(a, b) : [];
                    const persistent = hectares(both);
                    const appeared = b.length && a.length ? difference(b, a) : b,
                        receded = a.length && b.length ? difference(a, b) : a;
                    row.changeMap = { common, both, appeared, receded };
                    row.change = {
                        from: previous.date,
                        common: hectares(common),
                        gained: Math.max(0, hectares(b) - persistent),
                        persistent,
                        receded: Math.max(0, hectares(a) - persistent),
                    };
                }
            }
            bySource[obs.source] = join(bySource[obs.source] ?? [], c);
            for (const property of properties ?? []) {
                let result;
                try {
                    result = assessProperty(property, c, f);
                } catch {
                    result = { status: "Date insuficiente" };
                }
                if (!propertyHistory.has(property.id)) propertyHistory.set(property.id, []);
                propertyHistory
                    .get(property.id)
                    .push({ date: obs.acquired_at, status: result.status, wetHa: result.wetHa });
            }
            valid = nextValid;
            wet = nextWet;
            previousBySource.set(obs.source, {
                id: obs.observation_id,
                c,
                f,
                date: obs.acquired_at,
                source: obs.source,
            });
        } catch (e) {
            console.error("Event report geometry", e);
            row.unavailable = true;
            previousBySource.delete(obs.source);
        }
        rows.push(row);
    }
    const pairedLayers = new Set(rows.flatMap((r) => Object.values(r.parts).flat()));
    const partial =
        layers.some(
            (l) =>
                l.observation_id &&
                ["valid_coverage", "flood_extent"].includes(l.layer_type) &&
                !pairedLayers.has(l),
        ) ||
        rows.some((r) => r.unavailable) ||
        !rows.length ||
        layers.some((l) => l.status !== "available" && ["valid_coverage", "flood_extent"].includes(l.layer_type));
    const parcels =
        properties == null
            ? null
            : [...new Map(properties.map((p) => [p.id, p])).values()].map((p) => {
                  let result;
                  try {
                      result = assessProperty(p, valid, wet);
                      if (partial && result.status === "Fără detecție") result.status = "Date insuficiente";
                  } catch {
                      result = { status: "Date insuficiente" };
                  }
                  const { valid: validGeometry, wet: wetGeometry, ...metrics } = result;
                  return { p, result: metrics, history: propertyHistory.get(p.id) ?? [] };
              });
    return {
        sourceCoverage: Object.fromEntries(Object.entries(bySource).map(([k, v]) => [k, hectares(v)])),
        boundary,
        valid,
        wet,
        areaHa: hectares(boundary),
        validHa: hectares(valid),
        wetHa: hectares(wet),
        rows,
        parcels,
        partial,
        layers,
    };
}
