import {useDailyFlood} from "./useDailyFlood";
import {useMemo, useState, useEffect} from "react";
import EventMap from "./EventMap";
import {emsReferences, utcDay} from "../utils/observationMap.mjs";
import {observationPairs} from "../utils/propertyExposure.mjs";
import {dailyRoadLayers, isFloodDetection, selectedFloodLayer} from "../utils/mapLayers.mjs";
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
    const newestMaskDay = useMemo(()=>observationPairs(event.event_layers ?? [])
        .filter(row=>!run?.id || row.run_id===run.id).map(row=>utcDay(row.acquired_at)).filter(Boolean).sort().at(-1),
        [event.event_layers,run?.id]);
    const newestPreviewDay = all.filter(isFloodDetection).map(l => utcDay(l.acquired_at)).filter(Boolean).sort().at(-1);
    const day = selected === "all" || dates.includes(selected) ? selected : newestMaskDay || newestPreviewDay || satelliteDays.at(-1) || dates.at(-1) || "all";
    const [excluded,setExcluded] = useState([]);
    const {options, selected:included, data:loaded,reload} = useDailyFlood(event,run?.id,day,excluded);
    const daily = useMemo(()=> options.length && !included.length ? {error:"Selectează cel puțin o observație."} : loaded,[options.length,included.length,loaded]);
    useEffect(() => { onDay?.({eventId:event.id, runId:run?.id, day, daily}); }, [event.id, run?.id, day, daily, onDay]);
    const view = useMemo(() => {
        const include = l => day === "all" || utcDay(l.acquired_at) === day || staticLayer(l);
        return {imageLayers:imageLayers.filter(include), mapProducts:mapProducts.filter(include),
            emsLayers:ems.filter(include), roadAnalysisLayers:dailyRoadLayers(roadAnalysisLayers,roadTypes,day)};
    }, [day,imageLayers,mapProducts,ems,roadAnalysisLayers]);
    const automaticIds = [
        ...view.imageLayers.filter(l => selectedFloodLayer(l, options, included)).map(l => "image:" + l.id),
        ...view.mapProducts.filter(l => selectedFloodLayer(l, options, included)).map(l => "product:" + l.storage_path),
    ];
    const obs = radar.filter(o => day === "all" || utcDay(o.acquired_at) === day);
    const counts = ["sentinel1","sentinel2"].map(source => {
        const products = [...view.imageLayers,...view.mapProducts].filter(l => String(l.source).toLowerCase().replace(/[-_ ]/g,"") === source);
        return products.length;
    });
    const dateControls = <>
        <label className="map-date">Data observațiilor (UTC)<select value={day} onChange={e=>{setSelected(e.target.value);setExcluded([]);}}>
            <option value="all">Toate datele</option>
            {dates.map(d=><option key={d} value={d}>{formatDay(d)}</option>)}
        </select></label>
        {options.length>0 && <details className="map-acquisitions"><summary>Observații incluse · {included.length}/{options.length}</summary>
            {options.map(o=><label key={o.key}><input type="checkbox" checked={!excluded.includes(o.key)}
                onChange={e=>setExcluded(list=>list.includes(o.key)?list.filter(k=>k!==o.key):[...list,o.key])}/>
                <span>{o.source} · {new Date(o.acquired_at).toISOString().slice(11,19)} UTC<small>{o.observation_id}</small></span></label>)}
            {excluded.length>0 && <button className="btn btn-secondary btn-sm" onClick={()=>setExcluded([])}>Include toate observațiile</button>}
        </details>}
        {day !== "all" && <div className="map-feedback" role="status">{!options.length ? (automaticIds.length ? "Măștile sunt afișate. Pentru calculul expunerii lipsește acoperirea validă." : "Nu există măști cu acoperire validă pentru această dată.") :
            daily?.error ?? (!daily ? "Se combină măștile zilei…" : "")}
            {daily?.skipped?.length>0 && <p>Rezultat parțial · {daily.skipped.map(o=>o.source+" "+new Date(o.acquired_at).toISOString().slice(11,16)+" UTC").join(", ")} indisponibil.</p>}
            {included.length>0 && (daily?.error || daily?.skipped?.length>0) && <button className="btn btn-secondary btn-sm" onClick={reload}>Reîncearcă</button>}
        </div>}
    </>;
    return <section className="observation-map">
        <header className="om-head"><div><h2>Harta inundației</h2><p>{[event.locality,event.county].filter(Boolean).join(", ")}</p></div>
        {daily?.observations && <div className="water-total"><strong>{daily.wetHa.toLocaleString("ro-RO",{maximumFractionDigits:2})} <small>ha</small></strong><span>Apă detectată în selecție</span></div>}</header>
        <EventMap key={day} daily={daily} dateControls={dateControls} automaticIds={automaticIds}
            eventId={event.id} mapDay={day} runId={run?.id} {...props} {...view} aoi={event.aoi_geojson}/>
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

    </section>;
}
