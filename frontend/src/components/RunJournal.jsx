import {useEffect, useState} from "react";
import {supabase} from "../config/supabase";
import {ACTIVE_STATUSES} from "../services/pipelineService";

async function readAfter(runId, after) {
    const {data,error} = await supabase.from("pipeline_run_logs").select("id,created_at,source,entry")
        .eq("run_id",runId).gt("id",after).order("id").limit(200);
    if (error) throw error;
    return data;
}

function Entries({runId,active,statusLabels,sourceLabels}) {
    const [rows,setRows] = useState([]);
    const [error,setError] = useState("");
    const [loaded,setLoaded] = useState(false);
    useEffect(() => {
        let cancelled = false, timer, cursor = 0;
        const collected = [];
        async function load() {
            try {
                let batch;
                do {
                    batch = await readAfter(runId,cursor);
                    if (cancelled) return;
                    collected.push(...batch);
                    cursor = batch.at(-1)?.id ?? cursor;
                } while (batch.length === 200);
                setRows([...collected]);
                setLoaded(true);
                setError("");
            } catch {
                if (!cancelled) setError("Jurnalul nu a putut fi citit. Verifică migrarea 017 și conexiunea.");
            } finally {
                if (active && !cancelled) timer = setTimeout(load,5000);
            }
        }
        load();
        return () => {cancelled=true; clearTimeout(timer);};
    },[runId,active]);
    return <>{error && <p role="alert">{error}</p>}
        {!error && !rows.length && <p>{loaded ? "Nicio intrare salvată pentru această rulare." : "Se citește jurnalul…"}</p>}
        <ol>{rows.map(row => <li key={row.id}><time>{new Date(row.created_at).toLocaleString("ro-RO",{timeZone:"Europe/Bucharest"})}</time>
            {" · "}{sourceLabels[row.source] ?? row.source} · {statusLabels[row.entry] ?? row.entry}</li>)}</ol></>;
}

export default function RunJournal({latest,history,statusLabels,sourceLabels}) {
    const [open,setOpen] = useState(false);
    const [selected,setSelected] = useState("");
    const runs = [latest,...history.filter(r=>r.id!==latest.id)].sort((a,b)=>b.created_at.localeCompare(a.created_at));
    const id = runs.some(r=>r.id===selected) ? selected : latest.id;
    return <details onToggle={e=>setOpen(e.currentTarget.open)}><summary>Jurnalul procesării</summary>
        {open && <><label className="field">Rulare<select value={id} onChange={e=>setSelected(e.target.value)}>
            {runs.map(r=><option key={r.id} value={r.id}>{new Date(r.created_at).toLocaleString("ro-RO")} · {r.id.slice(0,8)}</option>)}
        </select></label><Entries key={id} runId={id} active={id===latest.id && ACTIVE_STATUSES.includes(latest.status)}
            statusLabels={statusLabels} sourceLabels={sourceLabels}/></>}
    </details>;
}
