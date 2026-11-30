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
