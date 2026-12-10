import {displayError} from "../utils/displayError.mjs";
import {makeDossier} from "../utils/propertyDossier.mjs";
import { useEffect, useMemo, useState } from "react";
import { addressOf, loadLayerPolygons as loadLayer } from "../services/propertyService";
import { downloadReport, listReports, REPORT_LABELS, saveReport } from "../services/reportService";
import { utcDay } from "../utils/observationMap.mjs";
import { assessDailyProperty, assessProperty, observationPairs } from "../utils/propertyExposure.mjs";
import { eventProperties } from "../services/caseFileService";
import PortfolioExportMenu from "./PortfolioExportMenu";

const categories = ["Potențial afectată", "Fără detecție", "Date insuficiente", "Localizare de verificat"];
const formatDate = value => new Date(value).toLocaleString("ro-RO", { timeZone: "UTC" }) + " UTC";

export default function EventPropertyAnalysis({ event, day = "all", daily, onMarkers, reportsVersion = 0 }) {
    const observations = useMemo(() => observationPairs(event.event_layers ?? []).filter(row => day === "all" || utcDay(row.acquired_at) === day), [event.event_layers, day]);
    const [selection, setSelection] = useState("");
    const individual = day === "all" ? observations.find(row => row.key === selection) ?? observations[0] : null;
    const observation = individual ?? (daily?.observations?.length ? {
        day, acquired_at:daily.observations[0].acquired_at, observation_id:daily.observations.map(o=>o.observation_id).join(", "),
        source:[...new Set(daily.observations.map(o=>o.source))].join(" + "), observations:daily.observations,
        skipped:daily.skipped, run_id:daily.observations[0].run_id
    } : null);
    const [properties, setProperties] = useState(null);
    const [files, setFiles] = useState(null);
    const [analysis, setAnalysis] = useState(null);
    const [limit, setLimit] = useState(5);
    const [ordering,setOrdering]=useState("name");
    const [portfolioError,setPortfolioError]=useState(""),[reportsError,setReportsError]=useState("");
    const [filter, setFilter] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let ignore = false;
        const reloadProperties = () => eventProperties(event.id, event.company_id).then(value => {
            if (!ignore) {setProperties(value);setPortfolioError("");}
        })
            .catch(err => { if (!ignore) setPortfolioError(displayError(err,"Portofoliul nu s-a încărcat. Reîncarcă evenimentul.")); });
        const onPortfolioUpdated = update => {
            if (update.detail?.companyId === event.company_id) reloadProperties();
        };
        reloadProperties();
        window.addEventListener("floodlens:portfolio-updated", onPortfolioUpdated);
        return () => {
            ignore = true;
            window.removeEventListener("floodlens:portfolio-updated", onPortfolioUpdated);
        };
    }, [event]);

    // Reîncărcăm fișierele și când alte analize ale evenimentului salvează un raport.
    useEffect(() => {
        let ignore = false;
        listReports(event).then(value => { if (!ignore) {setFiles(value);setReportsError("");} })
            .catch(err => { if (!ignore) setReportsError(displayError(err,"Lista rapoartelor nu s-a încărcat. Reîncearcă.")); });
        return () => { ignore = true; };
    }, [event, reportsVersion]);

    useEffect(() => {
        if (!individual) return;
        const controller = new AbortController();
        Promise.all([
            loadLayer(individual.parts.valid_coverage[0], controller.signal),
            loadLayer(individual.parts.flood_extent[0], controller.signal),
        ]).then(([coverage, flood]) => setAnalysis({ key: individual.key, coverage, flood }))
            .catch(err => { if (!controller.signal.aborted) setAnalysis({ key: individual.key, error: err.message }); });
        return () => controller.abort();
    }, [individual]);

    const current = day !== "all" ? daily : individual && analysis?.key === individual.key ? analysis : null;
    const rows = useMemo(() => (properties ?? []).map(property => {
        let result = {status: "Analiză indisponibilă"};
        if (current && !current.error) {
            try {
                result = assessDailyProperty(property, current);
            }
            catch { result = {status: "Analiză indisponibilă", reason: "Contur sau strat neutilizabil. Verifică geometria."}; }
        }
        return {...property, ...result};
    }), [properties, current]);

    async function downloadDossier(row) {
        setBusy(true);
        setError("");
        try {

            const response = await fetch(import.meta.env.BASE_URL + "fonts/dossier.ttf");
            if (!response.ok) throw new Error("Fontul fișei nu a putut fi încărcat.");
            const dossierObservation = observation.observations ? {...observation, observations:observation.observations.map(o=>({
                ...o,result:assessProperty(row,o.coverage,o.flood).status
            }))} : observation;
            const bytes = await makeDossier({event, row, observation:dossierObservation, address:addressOf(row), fontBytes:await response.arrayBuffer()});
            const url = URL.createObjectURL(new Blob([bytes], {type:"application/pdf"}));
            const anchor = document.createElement("a");
            anchor.href = url;
            anchor.download = "FloodLens-"+row.id+"-"+(observation.day ?? utcDay(observation.acquired_at))+".pdf";
            anchor.click();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
        } catch (err) { setError(displayError(err,"Raportul nu s-a descărcat. Verifică accesul și reîncearcă.")); }
        finally { setBusy(false); }
    }

    useEffect(() => {
        onMarkers({ eventId: event.id, runId: observation?.run_id, day, rows });
        return () => onMarkers(null);
    }, [event.id, day, observation?.run_id, rows, onMarkers]);

    const affectedCounts=new Map(),counts=new Map();
    for(const row of rows){counts.set(row.client_id,(counts.get(row.client_id)??0)+1);if(row.status==="Potențial afectată")affectedCounts.set(row.client_id,(affectedCounts.get(row.client_id)??0)+1);}
    const visible = rows.filter(row => !filter || row.status === filter).sort((a,b)=>{
        const delta=ordering==="affected"?(affectedCounts.get(b.client_id)??0)-(affectedCounts.get(a.client_id)??0):
            ordering==="count"?counts.get(b.client_id)-counts.get(a.client_id):0;
        return delta || String(a.company_clients?.name).localeCompare(String(b.company_clients?.name),"ro") || a.client_id.localeCompare(b.client_id) || a.id.localeCompare(b.id);
    });
    const clientIds = [...new Set(visible.map(row => row.client_id))];
    const displayed = new Set(clientIds.slice(0, limit));
    async function exportAnalysis() {
        setBusy(true);
        setError("");
        try {
            await saveReport(event, observation.day ? {...observation,acquired_at:null} : observation,
                ["Client", "Proprietate", "Adresă", "Latitudine", "Longitudine", "Rezultat", "Sursă", "Observație UTC", "ID observație","Interpretare"],
                visible.map(row => [row.company_clients?.name, row.name, addressOf(row), row.latitude, row.longitude, row.status,
                    observation.source, observation.observations?.map(o=>o.acquired_at).join(", ") ?? observation.acquired_at, observation.observation_id,row.reason]));
            setFiles(await listReports(event));
        } catch (err) {
            setError(displayError(err,"Raportul nu s-a descărcat. Verifică accesul și reîncearcă."));
        } finally {
            setBusy(false);
        }
    }

    return <>
        <section className="card grid gap-3">
            <h2>Expunerea proprietăților</h2>{portfolioError&&<p role="alert">{portfolioError}</p>}{reportsError&&<p role="alert">{reportsError}</p>}
            {!observations.length ? <p>Analiză indisponibilă. Pentru data afișată pe hartă este necesară o observație cu extinderea inundației și acoperirea validă.</p> :
                day !== "all" ? <p>Expunere pentru {day} UTC · {daily?.observations ? daily.observations.length+" observații analizate" : daily?.error ? "analiză indisponibilă" : "se pregătesc observațiile"}</p> :
                <label className="field">Observație<select disabled={busy} value={observation?.key ?? ""} onChange={e => {
                    setAnalysis(null);
                    setSelection(e.target.value);
                }}>
                    {observations.map(row => <option key={row.key} value={row.key}>{row.source} · {formatDate(row.acquired_at)} · {row.observation_id}</option>)}
                </select></label>}
            {(observation || (day !== "all" && observations.length > 0)) && !current && <p>Se încarcă straturile…</p>}
            {current?.error && <p role="alert">{current.error}</p>}
            {current && !current.error && properties && <>
                <p>Rezultatele folosesc conturul confirmat al terenului sau, pentru proprietăți punctuale, poziția confirmată. Apa vizibilă în apropiere poate fi în afara proprietății.</p>
                <label className="field">Ordonează clienții pentru selecția de pe hartă<select value={ordering} onChange={e=>{setOrdering(e.target.value);setLimit(5);}}><option value="name">Nume A–Z</option><option value="affected">Mai multe proprietăți potențial afectate</option><option value="count">Mai multe proprietăți</option></select></label>
                <label className="field">Rezultat<select value={filter} onChange={e => { setFilter(e.target.value); setLimit(5); }} disabled={busy}>
                    <option value="">Toate categoriile</option>
                    {categories.map(category => <option key={category}>{category}</option>)}
                </select></label>
                <div className="overflow-x-auto"><table className="table"><thead><tr><th>Client</th><th>Proprietate</th><th>Adresă</th><th>Rezultat la data selectată</th><th>Dosar și contact</th></tr></thead>
                    <tbody>{visible.filter(row => displayed.has(row.client_id)).map(row => <tr key={row.id}><td>{row.company_clients?.name}</td><td>{row.name}</td><td>{addressOf(row)}</td><td><strong>{row.status}</strong><p>{row.reason}</p></td><td>
                        <button className="btn btn-secondary btn-sm" disabled={busy || row.status === "Analiză indisponibilă"} onClick={() => downloadDossier(row)}>Descarcă fișa PDF</button>
                        <div className="grid gap-1">{row.company_clients?.email && <a href={"mailto:"+encodeURIComponent(row.company_clients.email)+"?subject="+encodeURIComponent("Verificare proprietate · "+event.title)+"&body="+encodeURIComponent(`Bună ziua,\n\nVă contactăm pentru verificarea proprietății ${row.name} în legătură cu evenimentul ${event.title}. Aveți observații sau fotografii de la fața locului?\n\nVă mulțumim!`)}>Pregătește e-mail</a>}
                        {row.company_clients?.phone && <a href={"tel:"+row.company_clients.phone.replace(/[^0-9+]/g,"")}>Sună · {row.company_clients.phone}</a>}
                        {!row.company_clients?.email && !row.company_clients?.phone && "Contact neînregistrat"}</div></td></tr>)}</tbody>
                </table></div>
                <button className="btn justify-self-start" disabled={busy || !visible.length} onClick={exportAnalysis}>Salvează și descarcă Excel</button>
                {!visible.length && <p>Nicio proprietate din zona evenimentului pentru acest filtru.</p>}
                {clientIds.length > limit && <button className="btn btn-secondary justify-self-start" onClick={() => setLimit(limit + 5)}>Mai mulți clienți ({limit}/{clientIds.length})</button>}
                <PortfolioExportMenu properties={rows}/>
            </>}
        </section>
        <section className="card grid gap-3">
            <h2>Fișiere</h2>
            {error && <p role="alert">{error}</p>}
            {files?.length === 0 && <p>Nu există rapoarte pentru acest eveniment.</p>}
            <ul className="grid gap-3">{files?.map(file => <li key={file.id}>
                <strong>{file.name}</strong> · {REPORT_LABELS[file.report_type] ?? file.report_type}
                <p>Generat {formatDate(file.created_at)}{file.acquired_at && ` · Observație ${file.source} ${formatDate(file.acquired_at)}`}</p>
                <button className="btn btn-secondary btn-sm" onClick={() => downloadReport(file).catch(err => setError(displayError(err,"Raportul nu s-a descărcat. Verifică accesul și reîncearcă.")))}>Descarcă</button>
            </li>)}</ul>
        </section>
    </>;
}
