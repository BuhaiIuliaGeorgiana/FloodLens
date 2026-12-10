import {supabase} from "../config/supabase";
import {displayError} from "../utils/displayError.mjs";
import EventReports from "../components/EventReports";
import {Catalog, DepthPanel, SectionNav} from "../components/EventTools";
import OpticalComparison from "../components/OpticalComparison";
import EventCaseFiles from "../components/EventCaseFiles";
import {SelectedPropertyContext} from "../context/SelectedPropertyContext";


import FloodHistory from "../components/FloodHistory";
import FloodEvolution from "../components/FloodEvolution";
import { latestImageLayers } from "../utils/mapLayers.mjs";
import ProcessingPanel from "../components/ProcessingPanel";
import { useAuth } from "../hooks/useAuth";
import EventPropertyAnalysis from "../components/EventPropertyAnalysis";
import { useCompany } from "../hooks/useCompany";


import { useState, useEffect, useMemo } from "react";
import { Link, useLocation, useParams } from "react-router";
import { getEventBySlug } from "../services/eventService";
import ObservationMap from "../components/ObservationMap";
import Icon from "../components/Icon";

const ROAD_ANALYSIS_TYPES = ["road_segments", "road_affected", "road_nodata"];
const ROAD_NON_MAP_TYPES = [
    ...ROAD_ANALYSIS_TYPES,
    "road_report_pdf",
    "road_report_csv",
    "road_summary",
];

function EventPage({ slug, processingError }){
    const { membership, company } = useCompany();
    const { user } = useAuth();
    const [reportsVersion, setReportsVersion] = useState(0);
    const [revision, setRevision] = useState(0);
    const [mapDate, setMapDate] = useState(null);
    const [propertyMarkers, setPropertyMarkers] = useState(null);
    const [selectedProperty, setSelectedProperty] = useState(null);
    const [loadedEvent,setEvent] = useState(null);
    const [loading,setLoading] = useState(true);
    const [error,setError] = useState("");

    const [mapView, setMapView] = useState("layers");
    const [selectedRun, setSelectedRun] = useState("");
    const runs = useMemo(() => {
        const ids = new Set((loadedEvent?.event_layers ?? []).map(layer => layer.run_id));
        return (loadedEvent?.pipeline_runs ?? []).filter(run => ids.has(run.id) || run.sentinel_products?.length || Object.keys(run.source_details ?? {}).length)
            .sort((a,b) => b.created_at.localeCompare(a.created_at));
    }, [loadedEvent]);
    const shown = runs.find(r => r.id === selectedRun) ?? runs[0];
    const products = useMemo(() => (shown?.sentinel_products ?? []).map(p => ({...p, privateProduct:true})), [shown]);
    const event = useMemo(() => !shown ? loadedEvent : {...loadedEvent,
        event_layers: loadedEvent.event_layers.filter(l => !l.run_id || l.run_id === shown.id ||
            (l.layer_type === "ems_reference" &&
             !l.acquired_at && !l.observation_id && l.status === "available"))}, [loadedEvent, shown]);

    useEffect(() => {
        let ignore = false;

        async function loadEvent(){
            if (revision === 0) setLoading(true);
            setError("");

            try{
                const data = await getEventBySlug(slug);

                if(!ignore){
                    setEvent(data);
                }

            }catch(err){
                if(!ignore){
                    console.error("Event",err);setError(displayError(err,"Evenimentul nu s-a încărcat. Verifică accesul și reîncearcă."));
                }

            }finally{
                if(!ignore){
                    setLoading(false);
                }
            }
        }

        loadEvent();

        return () => {
            ignore = true;
        };

    }, [slug, revision]);

    // Pick the map layers once per event, so the map
    // does not download the files again on every render
    const { roadsLayer, emsLayers, imageLayers, roadAnalysisLayers } = useMemo(() => {
    const available = (event?.event_layers ?? []).filter(
        (layer) => layer.status === "available" && layer.storage_path
    );

    return {
        roadsLayer:
            products.some(p => p.source === "osm" && p.layer_type === "roads" && p.storage_path) ? null :
            available.find((layer) => layer.layer_type === "roads" && layer.source === "osm") ?? null,

        emsLayers: available
            .filter((layer) => layer.layer_type === "ems_reference")
            .sort((a, b) => new Date(a.acquired_at) - new Date(b.acquired_at)),

        imageLayers: latestImageLayers(available.filter(
            (layer) => layer.kind === "image" && layer.bounds && !ROAD_NON_MAP_TYPES.includes(layer.layer_type)
        )),
        roadAnalysisLayers: available.filter(layer => ROAD_ANALYSIS_TYPES.includes(layer.layer_type)),
    };
}, [event, products]);

    const mapProducts = useMemo(() => [
        ...(event?.event_layers ?? []).filter(l => !ROAD_NON_MAP_TYPES.includes(l.layer_type) && l.kind === "geojson" && l.status === "available" &&
            (["sentinel1","sentinel2"].includes(String(l.source).toLowerCase().replace(/[-_ ]/g,"")) ||
             (l.source === "osm" && l.layer_type === "buildings" && !products.some(p => p.source === "osm" && p.layer_type === "buildings" && p.storage_path))) && l.storage_path),
        ...products.filter(p => !ROAD_NON_MAP_TYPES.includes(p.layer_type) && p.storage_path &&
            (p.format === "geojson" || ((p.format === "png" || p.preview_path) && p.bounds)))
    ], [event, products]);
    if(loading){
        return <p className="loading">Se încarcă evenimentul…</p>;
    }

    if(error){
        return <p role="alert">{error} <button className="btn btn-secondary" onClick={()=>setRevision(n=>n+1)}>Reîncearcă</button></p>;
    }

    if(!event){
        return(
            <div className="empty">
                <strong className="block text-deep-teal">Evenimentul nu a fost găsit</strong>
                <p>Este posibil să fie privat sau să nu mai existe.</p>
                <Link to="/" className="btn btn-secondary mt-4">Înapoi</Link>
            </div>
        );
    }

    // Get all layers belonging to the event
    const catalogProducts = runs.flatMap(r=>(r.sentinel_products??[]).map(p=>({...p,privateProduct:true,run_id:r.id})));
    const layers = (loadedEvent.event_layers??[]).filter(l=>!(l.source==="osm" && l.status==="unavailable" && catalogProducts.some(p=>p.source==="osm" && p.run_id===l.run_id && p.layer_type===l.layer_type && p.storage_path)))
        .map(l=>l.kind==="raster"?{...l,privateProduct:true}:l);
    const ownEvent = user && event.created_by === user.id;
    const companyAccess = membership?.company_id === event.company_id && membership?.profile_complete;
    const canProcess = event.visibility === "private" && (event.company_id
        ? companyAccess && (ownEvent || membership.role === "admin")
        : ownEvent);
    const place = [event.locality, event.county].filter(Boolean).join(", ");

    return(
        <SelectedPropertyContext.Provider value={{selectedProperty, setSelectedProperty}}>
        <>
            <Link to="/" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted no-underline hover:text-deep-teal"><Icon name="arrowLeft" className="size-4"/>Înapoi</Link>

            <div className="event-heading">
                <div>
                    <div className="eyebrow">Eveniment de inundație</div>
                    <h1 className="text-[1.75rem]">{event.title}</h1>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                        <span className="badge badge-muted"><Icon name="calendar" className="size-3"/>
                            {formatDay(event.started_at)}{event.ended_at && ` – ${formatDay(event.ended_at)}`}</span>
                        {place && <span className="badge badge-muted"><Icon name="pin" className="size-3"/>{place}</span>}
                        {!event.ended_at && <span className="badge badge-warning">În desfășurare</span>}
                        {event.visibility === "private" && <span className="badge badge-muted"><Icon name="lock" className="size-3"/>Privat</span>}
                    </div>
                </div>
                {event.visibility === "private" && event.company_id && companyAccess && <a className="btn btn-secondary" href="#dosare"><Icon name="briefcase" size={16}/>Dosare</a>}
            </div>

            <div className="grid gap-5 fl-event-body">
                <ProcessingPanel key={`processing-${event.id}`} history={event.pipeline_runs ?? []} eventId={event.id} canStart={Boolean(canProcess)}
                    onRunFinished={() => {setSelectedRun(""); setRevision(n => n + 1);}}/>
                {processingError && !loadedEvent?.pipeline_runs?.length && <p role="alert">
                    Evenimentul a fost salvat. Pornirea procesării nu a fost confirmată. Poți încerca din nou din panoul de procesare.
                </p>}

                {runs.length > 0 && <label className="field">Straturi afișate pentru rularea din
                    <select value={shown.id} onChange={e => setSelectedRun(e.target.value)}>
                        {runs.map(run => <option key={run.id} value={run.id}>
                            {new Date(run.created_at).toLocaleString("ro-RO")} · {run.id.slice(0,8)}
                        </option>)}
                    </select>
                </label>}
                <SectionNav sections={[[ "harta","Hartă"],...(mapView==="evolution"?[["comparatie-s2","Comparație"],["evolutie","Evoluție"]]:[]),...(companyAccess && event.company_id ? [["proprietati","Proprietăți"],["dosare","Dosare"]] : []),["adancime","Adâncime"],...(roadAnalysisLayers.length?[["infrastructura","Infrastructură"]]:[]),["produse","Produse"],["rapoarte","Rapoarte"]]}/>
                <div id="harta" role="group" aria-label="Vizualizarea hărții" className="event-views">
                    {[["layers", "Straturile evenimentului"], ["evolution", "Evoluția inundației"], ["history", "Istoricul inundațiilor"]].map(([value, label]) => (
                        <button key={value} type="button" aria-pressed={mapView === value}
                            className={mapView === value ? "btn" : "btn btn-secondary"}
                            onClick={() => setMapView(value)}><Icon name={{layers:"layers",evolution:"chart",history:"calendar"}[value]} size={16}/>{label}</button>
                    ))}
                </div>
                {mapView === "layers" ? (
                    <ObservationMap onDay={setMapDate} event={event} run={shown} key={`layers-${shown?.id ?? event.id}`}
                        properties={event.visibility === "private" && membership?.company_id === event.company_id && membership?.profile_complete && propertyMarkers?.eventId === event.id ? propertyMarkers.rows : []}
                        propertySearchEnabled={Boolean(event.visibility === "private" && event.company_id && companyAccess)}
                        roadsLayer={roadsLayer}
                        emsLayers={emsLayers}
                        roadAnalysisLayers={roadAnalysisLayers}
                        mapProducts={mapProducts}
                        imageLayers={imageLayers}
                    />
                ) : mapView === "history" ? (
                    <FloodHistory key={`history-${event.id}`} event={event}/>
                ) : (
                    <><div id="comparatie-s2"><OpticalComparison key={shown?.id ?? event.id} event={event} products={products} layers={imageLayers} quality={shown?.source_details?.sentinel2}/></div>
                    <div id="evolutie"><FloodEvolution key={`evolution-${shown?.id ?? event.id}`} event={event}
                    canSaveReport={Boolean(event.visibility === "private" && event.company_id && companyAccess)}
                    onReportSaved={() => setReportsVersion(n => n + 1)}/></div></>
                )}
                {event.visibility === "private" && membership?.company_id === event.company_id && membership?.profile_complete &&
                    <div id="proprietati"><EventPropertyAnalysis key={`properties-${shown?.id??event.id}`} daily={mapDate?.eventId === event.id && mapDate?.runId === shown?.id ? mapDate.daily : null} day={mapDate?.eventId === event.id && mapDate?.runId === shown?.id ? mapDate.day : "all"} event={event} onMarkers={setPropertyMarkers} reportsVersion={reportsVersion}/></div>}
                {event.visibility === "private" && event.company_id && companyAccess && <EventCaseFiles exposures={propertyMarkers?.eventId===event.id && propertyMarkers?.runId && propertyMarkers.runId===shown?.id && propertyMarkers.day===(mapDate?.day??"all")?new Map(propertyMarkers.rows.map(p=>[p.id,p.status])):null} key={`cases-${shown?.id??event.id}`} event={event}/>}

                <DepthPanel products={products}/>
                {roadAnalysisLayers.length>0&&<section className="card grid gap-2" id="infrastructura"><h2>Analiza infrastructurii</h2>
                    <p>Segmentele cu apă detectată și cele fără acoperire se pot consulta în straturile hărții. Rapoartele sunt asociate observației radar care le-a generat.</p>
                    {event.event_layers.filter(l=>l.layer_type==="road_report_pdf" && l.status==="available" && l.storage_path).map(l=><a key={l.id} href={supabase.storage.from("public-demo-layers").getPublicUrl(l.storage_path).data.publicUrl} target="_blank" rel="noreferrer">Descarcă raportul observației · {l.acquired_at}</a>)}</section>}
                <Catalog key={shown?.id??event.id} layers={layers} products={catalogProducts} run={shown}/>
                <EventReports key={[shown?.id??event.id,companyAccess?company?.id:"public"].join("/")} event={event} run={shown} company={companyAccess?company:null}/>
            </div>
        </>
        </SelectedPropertyContext.Provider>
    );
}


// Show a date as a Romanian calendar day
function formatDay(value){
    return new Date(value).toLocaleDateString("ro-RO", {
        timeZone: "Europe/Bucharest"
    });
}

export default function PublicEventPage() {
    const { slug } = useParams();
    const { state } = useLocation();
    return <EventPage key={slug} slug={slug} processingError={state?.processingError}/>;
}
