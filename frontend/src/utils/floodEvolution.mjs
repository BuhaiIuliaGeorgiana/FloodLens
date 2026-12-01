const PARTS = ["flood_extent", "valid_coverage", "flood_mask"];

// Observațiile evenimentului, cu straturile lor: extinderea, acoperirea validă și masca brută.
export function evolutionObservations(layers) {
    const groups = new Map();
    for (const layer of layers) {
        if (!layer.observation_id || !layer.acquired_at || layer.status !== "available" || !layer.storage_path
            || !PARTS.includes(layer.layer_type)) continue;
        const key = JSON.stringify([layer.source, layer.observation_id, layer.acquired_at, layer.run_id]);
        if (!groups.has(key)) groups.set(key, {
            key, source: layer.source, observation_id: layer.observation_id,
            acquired_at: layer.acquired_at, run_id: layer.run_id, run_created_at: layer.run?.created_at ?? "", parts: {},
        });
        const parts = groups.get(key).parts;
        // Un strat dublat în aceeași rulare face observația ambiguă.
        parts[layer.layer_type] = Object.hasOwn(parts, layer.layer_type) ? null : layer;
    }
    // Aceeași observație procesată în mai multe rulări apare o singură dată, din cea mai recentă rulare.
    const latest = new Map();
    for (const row of groups.values()) {
        if (!row.parts.flood_extent || !row.parts.valid_coverage) continue;
        const id = JSON.stringify([row.source, row.observation_id]);
        const kept = latest.get(id);
        if (!kept || row.run_created_at > kept.run_created_at
            || (row.run_created_at === kept.run_created_at && row.key > kept.key)) latest.set(id, row);
    }
    return [...latest.values()]
        .sort((a, b) => a.acquired_at.localeCompare(b.acquired_at) || a.key.localeCompare(b.key))
        .map(row => ({ ...row, comparable: Boolean(row.parts.flood_mask) }));
}

// Pentru prima versiune comparăm doar aceeași sursă, observații diferite, ambele cu mască.
export function canCompare(first, second) {
    return Boolean(first?.comparable && second?.comparable && first.source === second.source
        && first.observation_id !== second.observation_id);
}

export const EVOLUTION_CATEGORIES = [
    { key: "new", label: "Nou detectată", color: "#d62828" },
    { key: "persistent", label: "Persistentă", color: "#1d4ed8" },
    { key: "receded", label: "Nu mai este detectată", color: "#2a9d8f" },
    { key: "no_detection_both", label: "Fără detecție la ambele date", color: "#faf0c8" },
    { key: "unavailable", label: "Comparație indisponibilă (date insuficiente)", color: "#6b7280" },
];

const DIRECTIONS = { ASCENDING: "ascendentă", DESCENDING: "descendentă" };
const describeOrbit = ({ relative_orbit, direction }) =>
    `orbita relativă ${relative_orbit ?? "necunoscută"}, ${DIRECTIONS[direction] ?? "direcție necunoscută"}`;

// Măștile sunt deja comparate fiecare cu o referință din aceeași orbită, dar unghiul de vizare diferă între orbite.
export function geometryWarning(acquisition) {
    if (!acquisition) return null;
    const { first, second, same_direction, same_track } = acquisition;
    if (same_direction === null || same_track === null) {
        return "Geometria de achiziție nu este cunoscută pentru cel puțin o observație (procesată înaintea acestei versiuni). Re-procesează evenimentul pentru a o verifica.";
    }
    if (!same_direction) {
        return `Observațiile provin din direcții de orbită diferite (${describeOrbit(first)}; ${describeOrbit(second)}). Satelitul a privit zona din părți opuse, așa că o parte din diferențe pot proveni din geometrie, nu din schimbarea inundației.`;
    }
    if (!same_track) {
        return `Observațiile provin din orbite relative diferite (${describeOrbit(first)}; ${describeOrbit(second)}). Unghiul de vizare diferă, deci interpretează cu prudență diferențele mici.`;
    }
    return null;
}
