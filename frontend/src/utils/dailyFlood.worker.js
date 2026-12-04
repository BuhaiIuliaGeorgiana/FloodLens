import {mergeDaily} from "./dailyFlood.mjs";
import {polygonsOf} from "./propertyExposure.mjs";

async function load(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error("Strat indisponibil");
    return polygonsOf(await res.json());
}

self.onmessage = async ({data:{inputs,aoi}}) => {
    const observations = [], skipped = [];
    try {
        for (const {coverageUrl,floodUrl,...observation} of inputs) {
            try {
                const [coverage,flood] = await Promise.all([load(coverageUrl),load(floodUrl)]);
                observations.push({...observation,coverage,flood});
            } catch {
                skipped.push(observation);
            }
        }
        if (!observations.length) throw new Error("Straturile observațiilor nu au putut fi încărcate.");
        self.postMessage({...mergeDaily(observations,aoi),skipped});
    } catch (error) {
        self.postMessage({error:"Analiza nu este disponibilă. "+error.message});
    }
};
