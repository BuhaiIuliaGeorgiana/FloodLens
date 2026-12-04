import {useDailyFlood} from "./useDailyFlood";
import {useMemo, useState, useEffect} from "react";
import EventMap from "./EventMap";
import {emsReferences, utcDay} from "../utils/observationMap.mjs";
import {latestLayersByType} from "../utils/mapLayers.mjs";
import "./observationMap.css";

const formatDay = day => new Date(day+"T12:00:00Z").toLocaleDateString("ro-RO", {day:"numeric", month:"long", year:"numeric", timeZone:"UTC"});
const statuses = {ready:"Analiză disponibilă", partial:"Rezultat parțial", failed:"Analiză eșuată",
    waiting_for_data:"În așteptarea datelor", processing:"În procesare", SUCCESS:"Analiză disponibilă", NO_DATA:"Fără observație utilizabilă"};
const roadTypes = ["road_segments","road_affected","road_nodata"];
const staticLayer = layer => layer.source === "osm" && ["roads","buildings"].includes(layer.layer_type);

export default function ObservationMap({event, run, onDay, emsLayers, imageLayers, mapProducts, roadAnalysisLayers, ...props}) {
    const [selected, setSelected] = useState(null);
    const ems = useMemo(() => emsReferences(event,emsLayers), [event,emsLayers]);
    const details = run?.source_details;
    const radar = details?.sentinel1?.observations ?? [];
    const optical = details?.sentinel2?.scenes?.during;
    const all = [...imageLayers,...mapProducts,...roadAnalysisLayers,...ems];
    const dates = [...new Set([...all.map(l => utcDay(l.acquired_at)), ...radar.map(o => utcDay(o.acquired_at)), utcDay(optical?.date_utc)].filter(Boolean))].sort();
    const satelliteDays = [...imageLayers,...mapProducts].filter(l => ["sentinel1","sentinel2"].includes(String(l.source).toLowerCase().replace(/[-_ ]/g,"")))
        .map(l => utcDay(l.acquired_at)).filter(Boolean).sort();
    const day = selected === "all" || dates.includes(selected) ? selected : satelliteDays.at(-1) || dates.at(-1) || "all";
    const [choice,setChoice] = useState("");
    const {options, selected:single, data:daily,reload} = useDailyFlood(event,run?.id,day,choice);
    useEffect(() => { onDay?.({eventId:event.id, runId:run?.id, day, daily}); }, [event.id, run?.id, day, daily, onDay]);
    const view = useMemo(() => {
        const include = l => day === "all" || utcDay(l.acquired_at) === day || staticLayer(l);
        return {imageLayers:imageLayers.filter(include), mapProducts:mapProducts.filter(include),
            emsLayers:ems.filter(include), roadAnalysisLayers:latestLayersByType(roadAnalysisLayers.filter(include),roadTypes)};
    }, [day,imageLayers,mapProducts,ems,roadAnalysisLayers]);
    const obs = radar.filter(o => day === "all" || utcDay(o.acquired_at) === day);
    const counts = ["sentinel1","sentinel2"].map(source => {
        const products = [...view.imageLayers,...view.mapProducts].filter(l => String(l.source).toLowerCase().replace(/[-_ ]/g,"") === source);
        return products.length;
    });
    return <section className="observation-map">
        <header className="om-head"><div><h2>Harta evenimentului</h2><p>{[event.locality,event.county].filter(Boolean).join(", ")}</p></div>
        <label>Data observației (UTC)<select value={day} onChange={e => {setSelected(e.target.value); setChoice("");}}>
            <option value="all">Toate datele și straturile fără dată</option>
            {dates.map(d => <option key={d} value={d}>{formatDay(d)}</option>)}
        </select></label></header>
        {day !== "all" && <section className="daily-summary">
            <div className="daily-heading"><div><h3>{single ? "Observația selectată" : "Detecțiile zilei"}</h3>
                <p>Albastrul marchează apa detectată cel puțin o dată în intervalul afișat.</p></div>
                {options.length > 0 && <label>Observații<select value={single?.key ?? ""} onChange={e=>setChoice(e.target.value)}>
                    <option value="">Toate observațiile ({options.length})</option>
                    {options.map(o=><option key={o.key} value={o.key}>{o.source} · {new Date(o.acquired_at).toISOString().slice(11,19)} UTC · {o.observation_id}</option>)}
                </select></label>}</div>
            <div role="status">{!options.length ? "Nu există măști cu acoperire validă asociată. Previzualizările disponibile pot fi inspectate în lista straturilor."
                : daily?.error ? daily.error : !daily ? "Se combină măștile observațiilor…" :
                daily.flood.length ? "" : "Nicio detecție în acoperirea validă disponibilă."}
                {daily?.skipped?.length > 0 && <p>Rezultat parțial · Observații indisponibile: {daily.skipped.map(o=>o.source+" "+new Date(o.acquired_at).toISOString().slice(11,16)+" UTC").join(", ")}.</p>}
                {(daily?.error || daily?.skipped?.length > 0) && <button className="btn btn-secondary btn-sm" onClick={reload}>Reîncearcă</button>}</div>
            {daily?.observations && <div className="daily-legend"><span>Apă detectată</span><span>Analizat fără detecție</span><span>Fără acoperire în zona evenimentului</span></div>}
        </section>}
        <details className="daily-sources"><summary>Surse și calitatea datelor</summary>
        <div className="om-observations" aria-live="polite">
            {["Sentinel-1 · Radar","Sentinel-2 · Optic"].map((name,i) => <div key={name}>
                <strong>{name}</strong>{i === 0 && obs.some(o => o.status === "partial") && <em>Acoperire sau analiză parțială</em>}<span>{counts[i] ? counts[i]+" straturi disponibile" : "Fără strat publicat pentru selecție"}</span>
            </div>)}
            <div><strong>Copernicus EMS</strong><span>{view.emsLayers.length ? view.emsLayers.length+(view.emsLayers.length === 1 ? " referință cartografică" : " referințe cartografice") : "Fără referință pentru selecție"}</span></div>
        </div>
        {(obs.length > 0 || (optical && (day === "all" || utcDay(optical.date_utc) === day))) &&
            <details className="om-quality"><summary>Calitatea observațiilor</summary>
            {obs.map(o => <p key={o.observation_id}><b>Sentinel-1 · {o.acquired_at}</b> · {statuses[o.status] ?? o.status}
                {o.valid_coverage_pct != null && " · Acoperire validă "+Number(o.valid_coverage_pct).toLocaleString("ro-RO",{maximumFractionDigits:1})+"%"}
                {o.reason && <small>{o.reason}</small>}</p>)}
            {optical && (day === "all" || utcDay(optical.date_utc) === day) && <p><b>Sentinel-2 · {optical.date_utc} UTC</b>
                {details.sentinel2.analyzable_area_pct != null && " · Suprafață analizabilă "+Number(details.sentinel2.analyzable_area_pct).toLocaleString("ro-RO",{maximumFractionDigits:1})+"%"}</p>}
            </details>}
        </details>
        <EventMap key={day+"|"+(single?.key ?? "")} daily={daily} automaticIds={day === "all" ? undefined : []} {...props} {...view} aoi={event.aoi_geojson}/>
    </section>;
}
