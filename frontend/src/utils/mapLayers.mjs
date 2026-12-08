const fileName = layer => (layer.storage_path ?? "").split("/").pop();

// Fiecare reprocesare salvează din nou aceleași previzualizări; păstrăm doar cea mai recentă rulare.
export function latestImageLayers(layers) {
    const latest = new Map();
    for (const layer of layers) {
        const key = JSON.stringify([layer.source, layer.observation_id ?? null, layer.acquired_at ?? null,
            layer.period ?? null, layer.layer_type, fileName(layer)]);
        const kept = latest.get(key);
        if (!kept || (layer.run?.created_at ?? "") > (kept.run?.created_at ?? "")) latest.set(key, layer);
    }
    // Ordine cronologică; imaginile fără dată la final.
    return [...latest.values()].sort((a, b) => !a.acquired_at - !b.acquired_at
        || (a.acquired_at ?? "").localeCompare(b.acquired_at ?? ""));
}

export function latestLayersByType(layers, types) {
    return types.map(type => layers
        .filter(layer => layer.layer_type === type)
        .reduce((latest, layer) => {
            const timestamp = candidate => {
                const acquiredAt = Date.parse(candidate.acquired_at ?? "");
                if (Number.isFinite(acquiredAt)) return acquiredAt;
                const createdAt = Date.parse(candidate.run?.created_at ?? "");
                return Number.isFinite(createdAt) ? createdAt : Number.NEGATIVE_INFINITY;
            };
            return !latest || timestamp(layer) > timestamp(latest) ? layer : latest;
        }, null))
        .filter(Boolean);
}

export function isSimpleMapItem(item) {
    return item.id === "aoi" || item.id.startsWith("daily-") || item.id.startsWith("road-analysis:") ||
        item.group === "infrastructure";
}

export const layerGroups = {
    flood: ["Inundație", "Extinderea și măștile arată detecțiile potențiale. Acoperirea validă delimitează zona analizată."],
    depth: ["Adâncimea apei", "Estimare experimentală în metri; culorile sunt saturate la 3 m."],
    images: ["Imagini satelitare", "Imagini radar VV/VH și imagini optice în culori naturale."],
    indices: ["Indici de apă", "În previzualizările NDWI și MNDWI, valorile cresc de la brun spre albastru."],
    infrastructure: ["Infrastructură", "Drumuri și clădiri cartografiate. Straturile de expunere arată intersecția cu zona potențial inundată."],
    reference: ["Zonă și referințe", "Conturul punctat delimitează evenimentul. Poligoanele EMS oferă o referință independentă."],
};

export function mapLayerGroup(layer) {
    if (["osm", "osm_exposure"].includes(layer.source)) return "infrastructure";
    if (["water_depth", "water_depth_m"].includes(layer.layer_type)) return "depth";
    if (layer.layer_type === "ems_reference") return "reference";
    const file = (layer.storage_path || "").split("/").pop();
    if (["ndwi","mndwi"].includes(layer.layer_type) || /(?:^|_)(?:m?ndwi)(?:_|\.)/i.test(file)) return "indices";
    if (["satellite_image","true_colour"].includes(layer.layer_type)) return "images";
    return "flood";
}
