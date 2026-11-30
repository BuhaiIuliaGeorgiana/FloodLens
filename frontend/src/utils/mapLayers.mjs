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

const IMAGE_NAMES = {
    "radar_vv.png": "radar VV", "radar_vh.png": "radar VH",
    "true_colour.png": "culori reale", "flood_mask.png": "mască de inundație",
    "ndwi.png": "NDWI", "mndwi.png": "MNDWI",
};

// Numele afișat: sursa, ce arată imaginea, perioada și data, când există.
export function imageLabel(layer, formatDate) {
    const name = fileName(layer).toLowerCase();
    const kind = IMAGE_NAMES[name]
        ?? (name.endsWith("_vv.png") ? "radar VV" : name.endsWith("_vh.png") ? "radar VH"
            : name.endsWith("_mndwi.png") ? "MNDWI" : name.endsWith("_ndwi.png") ? "NDWI" : null);
    return [layer.source, kind, layer.period, layer.acquired_at ? formatDate(layer.acquired_at) : null]
        .filter(Boolean).join(" — ");
}
