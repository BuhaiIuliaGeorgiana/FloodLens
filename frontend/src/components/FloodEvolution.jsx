import { useEffect, useMemo, useState } from "react";
import { GeoJSON, ImageOverlay, MapContainer, TileLayer } from "react-leaflet";
import { supabase } from "../config/supabase";
import { productUrl } from "./SentinelMapLayer";
import { compareObservations, isPipelineConfigured } from "../services/pipelineService";
import { saveReport } from "../services/reportService";
import { canCompare, EVOLUTION_CATEGORIES, evolutionObservations, geometryWarning } from "../utils/floodEvolution.mjs";
import { polygonLeafletBounds } from "../utils/geo";
import "leaflet/dist/leaflet.css";

const DEFAULT_BOUNDS = [[43.6, 20.2], [48.3, 29.7]];
const publicUrl = path => supabase.storage.from("public-demo-layers").getPublicUrl(path).data.publicUrl;
const formatDate = value => new Date(value).toLocaleString("ro-RO", { timeZone: "UTC" }) + " UTC";
const formatHa = value => value.toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function loadGeoJson(layer, signal) {
    const response = await fetch(publicUrl(layer.storage_path), { signal });
    if (!response.ok) throw new Error("Stratul observației nu a putut fi încărcat.");
    const data = await response.json();
    if (data?.type !== "FeatureCollection") throw new Error("Strat GeoJSON invalid.");
    return data;
}

function optionLabel(row) {
    return `${formatDate(row.acquired_at)} · ${row.source}`;
}

export default function FloodEvolution({ event, canSaveReport, onReportSaved }) {
    const observations = useMemo(() => evolutionObservations(event.event_layers ?? []), [event.event_layers]);
    const comparable = observations.filter(row => row.source === "sentinel1" && row.comparable);
    const first = comparable[0];
    const last = comparable.findLast(row => canCompare(first, row));
    const [selection, setSelection] = useState(() => first?.key ?? observations.at(-1)?.key ?? "");
    const [compareKey, setCompareKey] = useState("");
    const [shown, setShown] = useState(null);
    const [comparison, setComparison] = useState(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState("");

    const observation = observations.find(row => row.key === selection);
    const partners = observations.filter(row => canCompare(observation, row));
    const other = partners.find(row => row.key === compareKey);

    // O singură dată: afișăm zona posibil inundată și zona analizată valid din acea observație.
    useEffect(() => {
        if (!observation || other) return;
        const controller = new AbortController();
        Promise.all([loadGeoJson(observation.parts.valid_coverage, controller.signal),
            loadGeoJson(observation.parts.flood_extent, controller.signal)])
            .then(([coverage, flood]) => setShown({ key: observation.key, coverage, flood }))
            .catch(err => { if (!controller.signal.aborted) setShown({ key: observation.key, error: err.message }); });
        return () => controller.abort();
    }, [observation, other]);

    // Două date: serviciul aliniază măștile și calculează categoriile.
    useEffect(() => {
        if (!observation || !other) return;
        let ignore = false;
        const key = `${observation.key}|${other.key}`;
        compareObservations(event.id, observation.parts.flood_mask.id, other.parts.flood_mask.id)
            .then(async data => {
                const pngUrl = await productUrl({ privateProduct: true }, data.png_path);
                if (!ignore) setComparison({ key, data: { ...data, pngUrl } });
            })
            .catch(err => { if (!ignore) setComparison({ key, error: err.message }); });
        return () => { ignore = true; };
    }, [event.id, observation, other]);

    const single = observation && !other && shown?.key === observation.key ? shown : null;
    const result = observation && other && comparison?.key === `${observation.key}|${other.key}` ? comparison : null;
    const warning = geometryWarning(result?.data?.acquisition);
    const compared = result?.data
        ? ["new", "persistent", "receded", "no_detection_both"].reduce((sum, key) => sum + result.data.areas_ha[key], 0)
        : 0;

    async function saveComparison() {
        const data = result.data;
        setBusy(true);
        setMessage("");
        try {
            await saveReport(event,
                { observation_id: `${data.first_observation_id} → ${data.second_observation_id}`,
                    source: data.source, acquired_at: data.second_acquired_at },
                ["Categorie", "Suprafață (ha)", "Eveniment", "Sursă", "Observația 1", "Data observației 1 (UTC)",
                    "Observația 2", "Data observației 2 (UTC)", "Regulă", "Avertisment geometrie"],
                EVOLUTION_CATEGORIES.map(category => [category.label, data.areas_ha[category.key], event.id, data.source,
                    data.first_observation_id, data.first_acquired_at, data.second_observation_id, data.second_acquired_at, data.rule,
                    geometryWarning(data.acquisition) ?? "Aceeași orbită relativă"]),
                { reportType: "flood_evolution", prefix: "evolutie-inundatie" });
            onReportSaved?.();
        } catch (err) {
            setMessage(err.message);
        } finally {
            setBusy(false);
        }
    }

    return <section className="card grid gap-3">
        <div className="card-header"><h2 className="card-title">Evoluția inundației</h2>
            <span className="badge badge-muted">{observations.length} observații</span></div>

        {!observations.length ? <p>Nu există încă observații cu zona posibil inundată și acoperirea validă pentru acest eveniment.</p> : <>
            {last && isPipelineConfigured && <button type="button" className="btn justify-self-start"
                disabled={selection === first.key && compareKey === last.key}
                onClick={() => {setSelection(first.key); setCompareKey(last.key); setMessage("");}}>
                Compară {formatDate(first.acquired_at)} → {formatDate(last.acquired_at)} · Sentinel-1
            </button>}
            <div className="grid gap-3 sm:grid-cols-2">
                <label className="field">Data observației<select value={selection} onChange={e => {
                    setSelection(e.target.value);
                    setCompareKey("");
                }}>
                    {observations.map(row => <option key={row.key} value={row.key}>{optionLabel(row)}</option>)}
                </select></label>
                <label className="field">Compară cu<select value={compareKey} disabled={!partners.length || !isPipelineConfigured}
                    onChange={e => setCompareKey(e.target.value)}>
                    <option value="">Fără comparație</option>
                    {partners.map(row => <option key={row.key} value={row.key}>{optionLabel(row)}</option>)}
                </select></label>
            </div>
            {observation && <p className="text-sm text-muted">Observație {observation.observation_id}</p>}
            {!partners.length && !last && <p className="text-sm text-muted">
                {!observation?.parts.flood_mask ? "Observația selectată nu are o mască Sentinel-1 pentru comparație."
                    : comparable.length === 1 ? "Această rulare conține o singură observație Sentinel-1 cu mască disponibilă."
                    : "Nu există o a doua observație comparabilă (aceeași sursă și mască de inundație disponibilă), deci nu putem face încă o comparație."}
            </p>}
            {partners.length > 0 && !isPipelineConfigured && <p className="text-sm text-muted">Comparația necesită serviciul de procesare, care nu este configurat.</p>}

            {observation && !other && !single && <p className="loading">Se încarcă observația…</p>}
            {single?.error && <p role="alert">{single.error}</p>}
            {other && !result && <p className="loading">Se compară observațiile…</p>}
            {result?.error && <p role="alert">{result.error}</p>}

            <div className="overflow-hidden rounded-xl border border-line">
                <MapContainer bounds={polygonLeafletBounds(event.aoi_geojson) ?? DEFAULT_BOUNDS} scrollWheelZoom={false}
                    style={{ height: "460px", width: "100%" }}>
                    <TileLayer attribution="&copy; OpenStreetMap contributors | Copernicus Sentinel data"
                        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"/>
                    {event.aoi_geojson && <GeoJSON data={event.aoi_geojson}
                        style={{ color: "#243F43", weight: 2, dashArray: "6 4", fill: false }}/>}
                    {single?.coverage && <GeoJSON key={`${single.key}-coverage`} data={single.coverage}
                        style={{ color: "#15803d", weight: 1, fillColor: "#bbf7d0", fillOpacity: 0.25 }}/>}
                    {single?.flood && <GeoJSON key={`${single.key}-flood`} data={single.flood}
                        style={{ color: "#1d4ed8", weight: 1, fillOpacity: 0.55 }}/>}
                    {result?.data && <ImageOverlay key={result.key} url={result.data.pngUrl} opacity={0.85}
                        bounds={[[result.data.bounds[1], result.data.bounds[0]], [result.data.bounds[3], result.data.bounds[2]]]}/>}
                </MapContainer>
            </div>

            {single && !single.error && <ul className="grid gap-1 text-sm">
                <Legend color="#1d4ed8">Zonă posibil inundată</Legend>
                <Legend color="#bbf7d0">Zonă analizată valid</Legend>
                <li className="text-muted">În afara zonei analizate valid nu avem date suficiente; lipsa datelor nu înseamnă lipsa inundației.</li>
            </ul>}

            {result?.data && <>
                <p className="text-sm">
                    De la <strong>{formatDate(result.data.first_acquired_at)}</strong> ({result.data.first_observation_id})
                    {" "}la <strong>{formatDate(result.data.second_acquired_at)}</strong> ({result.data.second_observation_id}) · {result.data.source}
                </p>
                {warning && <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">⚠ {warning}</p>}
                <div className="overflow-x-auto"><table className="table">
                    <thead><tr><th>Categorie</th><th className="text-right">Suprafață (ha)</th></tr></thead>
                    <tbody>{EVOLUTION_CATEGORIES.map(category => <tr key={category.key}>
                        <td><Legend color={category.color} as="span">{category.label}</Legend></td>
                        <td className="text-right">{formatHa(result.data.areas_ha[category.key])}</td>
                    </tr>)}</tbody>
                </table></div>
                <p className="text-sm text-muted">
                    Comparăm doar pixelii cu date valide la ambele observații ({formatHa(compared)} ha), pe aceeași grilă
                    de {result.data.grid.resolution_m} m ({result.data.grid.crs}), în zona evenimentului. Restul apar ca date insuficiente.
                    Categoriile descriu detecția satelitară, nu confirmă situația din teren.
                </p>
                {canSaveReport && <button className="btn justify-self-start" disabled={busy} onClick={saveComparison}>
                    Salvează raportul în Fișiere</button>}
                {message && <p role="alert">{message}</p>}
            </>}
        </>}
    </section>;
}

function Legend({ color, children, as: Tag = "li" }) {
    return <Tag className="inline-flex items-center gap-2">
        <span className="inline-block size-3 rounded-sm border border-line" style={{ background: color }}/>{children}
    </Tag>;
}
