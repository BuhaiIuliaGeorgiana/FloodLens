import {displayError} from "../utils/displayError.mjs";
import RunJournal from "./RunJournal";
import SentinelDetails from "./SentinelDetails";
import { useState, useEffect, useRef } from "react";

import { useAuth } from "../hooks/useAuth";
import {
    ACTIVE_STATUSES,
    isPipelineConfigured,
    getLatestRun,
    startProcessing,
} from "../services/pipelineService";

// How often to check the status while a run is in progress
const POLL_INTERVAL_MS = 5000;

const STATUS_LABELS = {
    queued: "În așteptare",
    processing: "În procesare",
    ready: "Finalizat",
    partial: "Rezultate parțiale",
    waiting_for_data: "În așteptarea imaginilor",
    failed: "Eșuat",
};

const SOURCE_LABELS = {
    sentinel1: "Sentinel-1",
    sentinel2: "Sentinel-2",
    water_depth: "Adâncimea estimată a apei",
    osm: "Date OpenStreetMap",
    exposure: "Expunerea infrastructurii",
};

function formatDateTime(value){
    return new Date(value).toLocaleString("ro-RO", {
        timeZone: "Europe/Bucharest"
    });
}

// "Proceseaza / Actualizeaza" button and the status of the latest run.
// Calls onRunFinished when a run ends, so the page can reload the layers.
function ProcessingPanel({ eventId, canStart, onRunFinished, history = [] }){
    const {user} = useAuth();
    const [run,setRun] = useState(null);
    const [loading,setLoading] = useState(true);
    const [starting,setStarting] = useState(false);
    const [error,setError] = useState("");

    const [submitError,setSubmitError] = useState("");
    const [notice,setNotice] = useState("");
    useEffect(()=>{if(!notice)return;const t=setTimeout(()=>setNotice(""),4000);return ()=>clearTimeout(t);},[notice]);
    const onRunFinishedRef = useRef(onRunFinished);
    const submitLock = useRef(false);
    const [revision, setRevision] = useState(0);
    const previousStatus = useRef(null);

    useEffect(() => {
        onRunFinishedRef.current = onRunFinished;
    }, [onRunFinished]);

    const isActive = ACTIVE_STATUSES.includes(run?.status);

    // Load the latest run, then keep checking while it is active
    useEffect(() => {
        let ignore = false;
        let timer = null;

        async function loadRun(){
            try{
                const data = await getLatestRun(eventId);

                if(ignore){
                    return;
                }

                setRun(data);
                setError("");

                const wasActive = ACTIVE_STATUSES.includes(previousStatus.current);
                const nowActive = data && ACTIVE_STATUSES.includes(data.status);

                if(wasActive && !nowActive){
                    setSubmitError("");setNotice("Rezultatele rulării au fost actualizate.");
                    onRunFinishedRef.current?.();
                }

                previousStatus.current = data?.status ?? null;

                if(nowActive){
                    timer = setTimeout(loadRun, POLL_INTERVAL_MS);
                }
            }catch(err){
                if(!ignore){
                    console.error("Pipeline status",err);setError(displayError(err,"Starea rulării nu s-a încărcat. Verifică din nou."));
                    if (ACTIVE_STATUSES.includes(previousStatus.current)) timer = setTimeout(loadRun, POLL_INTERVAL_MS);
                }
            }finally{
                if(!ignore){
                    setLoading(false);
                }
            }
        }

        loadRun();

        return () => {
            ignore = true;
            clearTimeout(timer);
        };

    // isActive restarts polling after a new run is started
    }, [eventId, isActive, revision]);

    async function handleProcess(osmRunId = null){
        if (submitLock.current || loading || isActive || !canStart) return;
        submitLock.current = true;
        setError("");
        setSubmitError("");setStarting(true);

        try{
            const runId = await startProcessing(eventId, osmRunId);

            // Show the new run as queued until the first status check.
            // The service creates the pipeline_runs row before replying.
            previousStatus.current = "queued";
            setRun({
                id: runId,
                status: "queued",
                source_status: {},
                message: null,
                created_at: new Date().toISOString(),
            });
        }catch(err){
            console.error("Pipeline submission",err);setSubmitError(displayError(err,"Procesarea nu a pornit. Verifică starea și reîncearcă."));
        }finally{
            submitLock.current = false;
            setRevision(n => n + 1);
            setStarting(false);
        }
    }

    const sources = Object.entries(run?.source_status ?? {});

    return(
        <section className="card grid gap-3">
            <h2>Procesarea evenimentului</h2>
            {user && canStart && (
                <button
                    className="btn justify-self-start"
                    onClick={() => handleProcess()}
                    disabled={!isPipelineConfigured || starting || isActive || loading}
                >
                    {starting
                        ? "Se pornește…"
                        : isActive ? "Procesare în curs" : run ? "Rulează din nou analiza" : "Procesează evenimentul"}
                </button>
            )}

            {loading && <p>Se verifică starea…</p>}

            {!loading && !run && !error && (
                <p>Nicio rulare înregistrată.</p>
            )}

            {run && (
                <div>
                    <p>
                        Stare: <strong>{STATUS_LABELS[run.status] ?? run.status}</strong>
                        {" "}(începută la {formatDateTime(run.created_at)})
                    </p>

                    {sources.length > 0 && (
                        <ul>
                            {sources.map(([source, status]) => (
                                <li key={source}>
                                    {SOURCE_LABELS[source] ?? source}:
                                    {" "}{STATUS_LABELS[status] ?? status}
                                </li>
                            ))}
                        </ul>
                    )}

                    {run.message && <p>{displayError(run.message,"Rularea conține rezultate incomplete. Consultă starea fiecărei surse.")}</p>}
                </div>
            )}

            <button type="button" className="btn btn-secondary justify-self-start" disabled={loading || starting}
                onClick={() => {setError(""); setLoading(true); setRevision(n => n + 1);}}>Verifică starea</button>
            {run && <RunJournal latest={run} history={history} statusLabels={STATUS_LABELS} sourceLabels={SOURCE_LABELS}/>}
            <SentinelDetails details={run?.source_details}/>
            {run && !isActive && !Object.keys(run.source_details ?? {}).length && <p>Detaliile Sentinel nu au fost salvate pentru această rulare.</p>}
            {user && canStart && !isActive && ["osm", "exposure"].some(key => ["failed", "partial"].includes(run?.source_status?.[key])) && (
                <button className="btn btn-secondary justify-self-start" disabled={starting || loading || !isPipelineConfigured}
                    onClick={() => handleProcess(run.id)}>Reîncearcă OSM și expunerea</button>
            )}


            {user && canStart && !isPipelineConfigured && (
                <p>Configurează VITE_PIPELINE_URL pentru a porni procesarea.</p>
            )}

            {error && <p role="alert">{error}</p>}{submitError && <p role="alert">{submitError}</p>}{notice && <p role="status">{notice}</p>}
        </section>
    );
}

export default ProcessingPanel;
