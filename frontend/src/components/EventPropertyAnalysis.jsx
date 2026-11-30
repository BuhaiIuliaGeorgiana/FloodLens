import { useEffect, useMemo, useState } from "react";
import { supabase } from "../config/supabase";
import { addressOf, listProperties } from "../services/propertyService";
import { downloadReport, listReports, REPORT_LABELS, saveReport } from "../services/reportService";
import { classifyProperty, observationPairs, polygonsOf } from "../utils/propertyExposure.mjs";

async function loadLayer(layer, signal) {
    const { data } = supabase.storage.from("public-demo-layers").getPublicUrl(layer.storage_path);
    const response = await fetch(data.publicUrl, { signal });
    if (!response.ok) throw new Error("Stratul nu a putut fi încărcat.");
    return polygonsOf(await response.json());
}

const categories = ["Potențial afectată", "Fără detecție", "Date insuficiente", "Localizare de verificat"];
const formatDate = value => new Date(value).toLocaleString("ro-RO", { timeZone: "UTC" }) + " UTC";

export default function EventPropertyAnalysis({ event, onMarkers, reportsVersion = 0 }) {
    const observations = useMemo(() => observationPairs(event.event_layers ?? []), [event.event_layers]);
    const [selection, setSelection] = useState("");
    const observation = observations.find(row => row.key === selection);
    const [properties, setProperties] = useState(null);
    const [files, setFiles] = useState(null);
    const [analysis, setAnalysis] = useState(null);
    const [filter, setFilter] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let ignore = false;
        listProperties(event.company_id).then(value => { if (!ignore) setProperties(value); })
            .catch(err => { if (!ignore) setError(err.message); });
        return () => { ignore = true; };
    }, [event]);

    // Reîncărcăm fișierele și când alte analize ale evenimentului salvează un raport.
    useEffect(() => {
        let ignore = false;
        listReports(event).then(value => { if (!ignore) setFiles(value); })
            .catch(err => { if (!ignore) setError(err.message); });
        return () => { ignore = true; };
    }, [event, reportsVersion]);

    useEffect(() => {
        if (!observation) return;
        const controller = new AbortController();
        Promise.all([
            loadLayer(observation.parts.valid_coverage[0], controller.signal),
            loadLayer(observation.parts.flood_extent[0], controller.signal),
        ]).then(([coverage, flood]) => setAnalysis({ key: observation.key, coverage, flood }))
            .catch(err => { if (!controller.signal.aborted) setAnalysis({ key: observation.key, error: err.message }); });
        return () => controller.abort();
    }, [observation]);

    const current = observation && analysis?.key === observation.key ? analysis : null;
    const rows = useMemo(() => (properties ?? []).map(property => ({
        ...property,
        status: current && !current.error ? classifyProperty(property, current.coverage, current.flood) : "Analiză indisponibilă",
    })), [properties, current]);

    useEffect(() => {
        onMarkers({ eventId: event.id, rows });
        return () => onMarkers(null);
    }, [event.id, rows, onMarkers]);

    const visible = rows.filter(row => !filter || row.status === filter);
    async function exportAnalysis() {
        setBusy(true);
        setError("");
        try {
            await saveReport(event, observation,
                ["Client", "Proprietate", "Adresă", "Latitudine", "Longitudine", "Rezultat", "Sursă", "Observație UTC", "ID observație"],
                visible.map(row => [row.company_clients?.name, row.name, addressOf(row), row.latitude, row.longitude, row.status,
                    observation.source, observation.acquired_at, observation.observation_id]));
            setFiles(await listReports(event));
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    }

    return <>
        <section className="card grid gap-3">
            <h2>Expunerea proprietăților</h2>
            {!observations.length ? <p>Analiză indisponibilă. Este necesară o observație cu extinderea inundației și acoperirea validă.</p> :
                <label className="field">Observație<select disabled={busy} value={selection} onChange={e => {
                    setAnalysis(null);
                    setSelection(e.target.value);
                }}>
                    <option value="">Alege o observație</option>
                    {observations.map(row => <option key={row.key} value={row.key}>{row.source} · {formatDate(row.acquired_at)} · {row.observation_id}</option>)}
                </select></label>}
            {observation && !current && <p>Se încarcă straturile…</p>}
            {current?.error && <p role="alert">{current.error}</p>}
            {current && !current.error && properties && <>
                <p>Clasificarea evaluează expunerea potențială la coordonatele proprietății.</p>
                <label className="field">Rezultat<select value={filter} onChange={e => setFilter(e.target.value)} disabled={busy}>
                    <option value="">Toate categoriile</option>
                    {categories.map(category => <option key={category}>{category}</option>)}
                </select></label>
                <div className="overflow-x-auto"><table className="table"><thead><tr><th>Client</th><th>Proprietate</th><th>Adresă</th><th>Rezultat</th></tr></thead>
                    <tbody>{visible.map(row => <tr key={row.id}><td>{row.company_clients?.name}</td><td>{row.name}</td><td>{addressOf(row)}</td><td>{row.status}</td></tr>)}</tbody>
                </table></div>
                <button className="btn justify-self-start" disabled={busy || !visible.length} onClick={exportAnalysis}>Salvează și descarcă Excel</button>
            </>}
        </section>
        <section className="card grid gap-3">
            <h2>Fișiere</h2>
            {error && <p role="alert">{error}</p>}
            {files?.length === 0 && <p>Nu există rapoarte pentru acest eveniment.</p>}
            <ul className="grid gap-3">{files?.map(file => <li key={file.id}>
                <strong>{file.name}</strong> · {REPORT_LABELS[file.report_type] ?? file.report_type}
                <p>Generat {formatDate(file.created_at)}{file.acquired_at && ` · Observație ${file.source} ${formatDate(file.acquired_at)}`}</p>
                <button className="btn btn-secondary btn-sm" onClick={() => downloadReport(file).catch(err => setError(err.message))}>Descarcă</button>
            </li>)}</ul>
        </section>
    </>;
}
