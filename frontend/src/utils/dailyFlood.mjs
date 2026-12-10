import {area} from "@turf/area";
import * as clip from "./geometry.mjs";
import { observationPairs } from "./propertyExposure.mjs";
import { utcDay } from "./observationMap.mjs";

export function observationsOnDay(layers, day, runId) {
    return observationPairs(layers).filter(row => utcDay(row.acquired_at) === day &&
        (runId == null || row.run_id === runId)).sort((a,b) => a.acquired_at.localeCompare(b.acquired_at) || a.key.localeCompare(b.key));
}

export function mergeDaily(observations, aoi, skipped = []) {
    const coverageParts = [], wetParts = [], contributions = [];
    for (const obs of observations) {
        try {
            const valid = obs.coverage.length && aoi ? clip.intersection(obs.coverage,aoi.coordinates) : obs.coverage;
            const wet = valid.length && obs.flood.length ? clip.intersection(obs.flood,valid) : [];
            if (valid.length) coverageParts.push(valid);
            if (wet.length) wetParts.push(wet);
            contributions.push({...obs,coverage:valid,flood:wet});
        } catch (error) {
            console.error("Observation geometry", obs.observation_id, error);
            skipped.push({source:obs.source, observation_id:obs.observation_id, acquired_at:obs.acquired_at});
        }
    }
    if (observations.length && !contributions.length) throw new Error("Nicio observație selectată nu poate fi analizată.");
    const coverage = coverageParts.length ? clip.union(...coverageParts) : [];
    const flood = wetParts.length ? clip.union(...wetParts) : [];
    const unknown = aoi ? clip.difference(aoi.coordinates,coverage) : [];
    const wetHa = area({type:"MultiPolygon",coordinates:flood}) / 10000;
    return {coverage,flood,unknown,wetHa,observations:contributions,skipped};
}
