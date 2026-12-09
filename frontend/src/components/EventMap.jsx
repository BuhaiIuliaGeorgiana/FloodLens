import {naturalColour, sortLayers, utcDay} from "../utils/observationMap.mjs";
import SentinelMapLayer from "./SentinelMapLayer";
import { isSimpleMapItem, layerGroups, mapLayerGroup } from "../utils/mapLayers.mjs";
import { Fragment, useContext, useMemo, useState, useEffect } from "react";
import { layerLabel } from "../utils/sentinelLabels";
import { CircleMarker, Pane, Popup, useMap } from "react-leaflet";
import { dailySearchExposure, ha } from "../utils/propertyExposure.mjs";
import { addressOf } from "../services/propertyService";
import {
    MapContainer,
    TileLayer,
    GeoJSON,
    ImageOverlay,
} from "react-leaflet";

import { supabase } from "../config/supabase";
import { polygonLeafletBounds } from "../utils/geo";
import { searchEventProperties } from "../services/pipelineService";
import { SelectedPropertyContext } from "../context/SelectedPropertyContext";
import "leaflet/dist/leaflet.css";

// Used only when an event has no zone saved
const DEFAULT_BOUNDS = [[43.6, 20.2], [48.3, 29.7]];

// One color per EMS date, from the earliest to the latest
const EMS_COLORS = ["#f4a261", "#d62828", "#6a0dad", "#2a9d8f"];
const EMPTY_SEARCH_RESULTS = [];

// Download a GeoJSON file from Supabase Storage
async function loadGeoJson(layer){
    const storagePath = layer.storage_path;
    const url = layer.asset ? import.meta.env.BASE_URL + layer.asset : supabase.storage
        .from("public-demo-layers")
        .getPublicUrl(storagePath).data.publicUrl;

    const response = await fetch(url);

    if(!response.ok){
        throw new Error(`Could not load ${storagePath}`);
    }

    const data = await response.json();

    if(data.type !== "FeatureCollection"){
        throw new Error(`Invalid GeoJSON file: ${storagePath}`);
    }

    return data;
}

function formatDate(value){
    if(!value){
        return "dată necunoscută";
    }

    return new Date(value).toLocaleString("ro-RO", {
        timeZone: "UTC",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
    }) + " UTC";
}

// Show the attributes of a flood polygon when it is clicked
function bindFloodPopup(feature, leafletLayer){
    const props = feature.properties ?? {};
    const lines = [];

    if(props.area_ha !== undefined){
        lines.push(`Flooded area: ${props.area_ha} ha`);
    }

    if(props.acq_utc){
        lines.push(`Image acquired: ${props.acq_utc} UTC`);
    }

    if(lines.length > 0){
        // Use textContent so attribute values are displayed as plain text.
        const popup = document.createElement("div");
        popup.style.whiteSpace = "pre-line";
        popup.textContent = lines.join("\n");

        leafletLayer.bindPopup(popup);
    }
}

function formatRoadLength(value){
    const length = Number(value);
    return Number.isFinite(length)
        ? `${length.toLocaleString("ro-RO", {maximumFractionDigits:1})} m`
        : "indisponibil";
}

function formatRoadPercentage(value){
    if(value === null || value === undefined){
        return "indisponibil";
    }

    const percentage = Number(value);
    return Number.isFinite(percentage)
        ? `${percentage.toLocaleString("ro-RO", {maximumFractionDigits:1})}%`
        : "indisponibil";
}

function bindRoadPopup(feature, leafletLayer, segmentPropertiesById){
    const featureProperties = feature.properties ?? {};
    const props = {
        ...featureProperties,
        ...(segmentPropertiesById.get(String(featureProperties.segment_id)) ?? {}),
    };
    const popup = document.createElement("div");
    popup.style.whiteSpace = "pre-line";
    popup.textContent = [
        `${props.name_display || "fără nume"} (OSM ${props.osm_id ?? "indisponibil"})`,
        `Lungime analizată: ${formatRoadLength(props.valid_m)}`,
        `Lungime posibil afectată: ${formatRoadLength(props.affected_m)}`,
        `Procent posibil afectat: ${formatRoadPercentage(props.affected_pct)}`,
        `Lungime fără date suficiente: ${formatRoadLength(props.nodata_m)}`,
        `Data observației: ${props.observation_date ?? "indisponibil"} · Sursă: ${props.source ?? "indisponibil"}`,
        "Expunere potențială, nu confirmă dacă drumul este circulabil.",
    ].join("\n");
    leafletLayer.bindPopup(popup);
}

function SelectedPropertyViewport({property, zoomTrigger}) {
    const map = useMap();
    useEffect(() => {
        if (!property) return;

        const polyBounds = property.boundary_geojson
            ? polygonLeafletBounds(property.boundary_geojson)
            : null;
        if (polyBounds) {
            map.fitBounds(polyBounds, {padding: [48, 48], maxZoom: 17});
            return;
        }

        if (property.bbox?.length === 4) {
            const [west, south, east, north] = property.bbox;
            if ([west, south, east, north].every(Number.isFinite)) {
                if (west === east && south === north) {
                    map.setView([south, west], 17);
                } else {
                    map.fitBounds([[south, west], [north, east]], {padding: [48, 48], maxZoom: 17});
                }
                return;
            }
        }

        if (property.latitude != null && property.longitude != null) {
            map.setView([property.latitude, property.longitude], 17);
        }
    }, [map, property, zoomTrigger]);
    return null;
}

const exposureStatus = {
    affected: ["Potențial afectată", "badge-danger"],
    not_affected: ["Fără detecție", "badge-success"],
    no_data: ["Date insuficiente", "badge-warning"],
};

function EventMap({
    dateControls, daily, automaticIds, aoi, roadsLayer, emsLayers, roadAnalysisLayers = [],
    imageLayers = [], mapProducts = [], properties = [], eventId, propertySearchEnabled = false,
    mapDay = "all", runId,
}){
    const [productError,setProductError] = useState("");
    const [roads,setRoads] = useState(null);
    const [floods,setFloods] = useState([]);
    const [roadAnalysis,setRoadAnalysis] = useState([]);
    const [loading,setLoading] = useState(true);
    const [error,setError] = useState("");
    const [searchText,setSearchText] = useState("");
    const [searchState,setSearchState] = useState({key: null, results: [], loading: false, error: ""});
    const [searchOpen,setSearchOpen] = useState(false);
    const [activeResult,setActiveResult] = useState(-1);
    const selection = useContext(SelectedPropertyContext);
    const selectedProperty = selection?.selectedProperty ?? null;
    const setSelectedProperty = selection?.setSelectedProperty;
    const [zoomTrigger, setZoomTrigger] = useState(0);
    const inspectedProperty = useMemo(() => {
        if (!selectedProperty) return null;
        const full = properties.find(p => p.id === selectedProperty.id);
        return full ? {...selectedProperty, ...full} : selectedProperty;
    }, [selectedProperty, properties]);
    const pct = (part, total) => total > 0
        ? `${Math.round((part / total) * 100)}%`
        : "0%";
    const searchKey = JSON.stringify([searchText.trim(), mapDay, runId]);
    const currentSearch = searchState.key === searchKey ? searchState : null;
    const searchResults = useMemo(() => {
        const results = currentSearch?.results ?? EMPTY_SEARCH_RESULTS;
        if (mapDay === "all" || !results.length) return results;
        const byId = new Map(properties.map(row => [row.id, row]));
        return results.map(group => ({...group, properties: group.properties.map(property => {
            const row = byId.get(property.id);
            return {...property, exposure: dailySearchExposure(row, daily)};
        })}));
    }, [currentSearch, mapDay, properties, daily]);
    const searchLoading = Boolean(searchText.trim()) && (currentSearch?.loading ?? true);
    const searchError = currentSearch?.error ?? "";

    const flatResults = useMemo(() => searchResults.flatMap(group =>
        group.properties.map(property => ({...property, client: group.client}))
    ), [searchResults]);

    useEffect(() => {
        if (!propertySearchEnabled || !eventId || !searchText.trim()) {
            return undefined;
        }
        const controller = new AbortController();
        const query = searchText.trim();
        const timer = setTimeout(() => {
            setSearchState({key: searchKey, results: [], loading: true, error: ""});
            searchEventProperties(eventId, {query, day: mapDay, runId, signal: controller.signal})
                .then(data => {
                    if (!controller.signal.aborted) {
                        setSearchState({key: searchKey, results: data.results ?? [], loading: false, error: ""});
                        setSearchOpen(true);
                        setActiveResult(-1);
                    }
                })
                .catch(err => {
                    if (!controller.signal.aborted) {
                        setSearchState({key: searchKey, results: [], loading: false, error: err.message});
                    }
                });
        }, 300);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [eventId, mapDay, propertySearchEnabled, runId, searchKey, searchText]);

    function selectSearchResult(property) {
        setSelectedProperty?.(property);
        setSearchOpen(false);
    }

    function handleSearchKeyDown(event) {
        if (event.key === "Escape") {
            setSearchOpen(false);
            return;
        }
        if (!flatResults.length) return;
        if (event.key === "ArrowDown") {
            event.preventDefault();
            setSearchOpen(true);
            setActiveResult(index => (index + 1) % flatResults.length);
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setSearchOpen(true);
            setActiveResult(index => index < 0 ? flatResults.length - 1 : (index - 1 + flatResults.length) % flatResults.length);
        } else if (event.key === "Enter" && searchOpen && flatResults.length) {
            event.preventDefault();
            selectSearchResult(flatResults[activeResult] ?? flatResults[0]);
        }
    }

    useEffect(() => {
        let ignore = false;

        async function loadLayers(){
            setLoading(true);
            setError("");
            setProductError("");
            setRoads(null);
            setFloods([]);
            setRoadAnalysis([]);

            const errors = [];
            async function load(layer) {
                try {
                    const data = await loadGeoJson(layer);
                    return {layer, data};
                } catch (error) {
                    errors.push(layer.layer_type + " (" + error.message + ")");
                    return null;
                }
            }

            const [base, ems, analysis] = await Promise.all([
                roadsLayer ? load(roadsLayer) : null,
                Promise.all(emsLayers.map(load)),
                Promise.all(roadAnalysisLayers.map(load)),
            ]);
            if (ignore) return;
            setRoads(base?.data ?? null);
            setFloods(ems.filter(Boolean));
            setRoadAnalysis(analysis.filter(Boolean));
            if (errors.length) setError(errors.join(", "));
            setLoading(false);
        }

        loadLayers();

        return () => {
            ignore = true;
        };

    }, [roadsLayer, emsLayers, roadAnalysisLayers]);





    const [choices, setChoices] = useState({});
    const [photo, setPhoto] = useState(null);
    const items = [];
    if (aoi) items.push({id:"aoi", group:"reference", name:"Zona evenimentului", initial:true,
        view:<GeoJSON data={aoi} style={{color:"#243F43",weight:2,dashArray:"6 4",fill:false}}/>});
    for (const layer of imageLayers) {
        const [w,s,e,n] = layer.bounds;
        const { data } = supabase.storage.from("public-demo-layers").getPublicUrl(layer.storage_path);
        items.push({id:"image:"+layer.id, group:mapLayerGroup(layer), name:layerLabel(layer), rgb:naturalColour(layer), day:utcDay(layer.acquired_at), type:layer.layer_type,
            depthLegend:["water_depth","water_depth_m"].includes(layer.layer_type),
            view:<ImageOverlay url={data.publicUrl} bounds={[[s,w],[n,e]]} opacity={naturalColour(layer) ? 1 : 0.8} zIndex={naturalColour(layer) ? 1 : 2} eventHandlers={{error:()=>setProductError("Imaginea selectată nu a putut fi încărcată.")}} attribution="Copernicus Sentinel data"/>});
    }
    for (const product of mapProducts) {
        items.push({id:"product:"+product.storage_path, group:mapLayerGroup(product), name:layerLabel(product), rgb:naturalColour(product), day:utcDay(product.acquired_at), type:product.layer_type,
            view:<SentinelMapLayer layer={product} onError={setProductError}/>});
    }
    if (roads) items.push({id:"roads", group:"infrastructure", name:"Drumuri (OpenStreetMap)", initial:true,
        view:<GeoJSON data={roads} style={{color:"#0077cc",weight:2}}/>});
    floods.forEach(({layer,data},i) => items.push({id:"ems:"+layer.id, group:"reference",
        name:`Copernicus EMS · ${formatDate(layer.acquired_at)}`, initial:false,
        view:<GeoJSON data={data} style={{color:EMS_COLORS[i % EMS_COLORS.length],weight:1,fillOpacity:0.4}}
            onEachFeature={bindFloodPopup}/>}));
    const roadLayerStyles = {
        road_segments: {color:"#888", weight:2},
        road_affected: {color:"#d32f2f", weight:5},
        road_nodata: {color:"#f9a825", weight:4, dashArray:"6 6"},
    };
    const roadLayerNames = {
        road_segments: "Drumuri (segmente)",
        road_affected: "Drumuri: posibil afectate",
        road_nodata: "Drumuri: fără date suficiente",
    };
    const roadLayerOrder = ["road_segments", "road_nodata", "road_affected"];
    const segmentPropertiesById = new Map(
        (roadAnalysis.find(({layer}) => layer.layer_type === "road_segments")?.data.features ?? [])
            .filter(feature => feature.properties?.segment_id != null)
            .map(feature => [String(feature.properties.segment_id), feature.properties])
    );
    const bindRoadFeaturePopup = (feature, leafletLayer) =>
        bindRoadPopup(feature, leafletLayer, segmentPropertiesById);

    for(const type of roadLayerOrder){
        const entry = roadAnalysis.find(({layer}) => layer.layer_type === type);
        if(!entry) continue;

        const style = roadLayerStyles[type];
        items.push({
            id:`road-analysis:${entry.layer.id}`,
            group:"infrastructure",
            name:roadLayerNames[type] + (entry.layer.acquired_at ? " · " + formatDate(entry.layer.acquired_at) : ""),
            initial:true,
            legendStyle:style,
            view:type === "road_segments" ? <>
                <GeoJSON data={entry.data} style={style}/>
                <GeoJSON data={entry.data}
                    style={{color:"#888", opacity:0, weight:14}}
                    onEachFeature={bindRoadFeaturePopup}/>
            </> : <GeoJSON data={entry.data} style={style}
                onEachFeature={bindRoadFeaturePopup}/>,
        });
    }
    if (daily?.observations) {
        const layers = [
            ["unknown","Fără acoperire",daily.unknown,"#69747d",0.26],
            ["coverage","Suprafață analizată",daily.coverage,"#83b9d1",0.25],
            ["water","Apă detectată",daily.flood,"#126fae",0.75],
        ];
        for (const [id,name,coordinates,color,fillOpacity] of layers) {
            if (coordinates.length) items.push({id:"daily-"+id, name,group:"flood",initial:true,swatch:color,
                view:<GeoJSON key={daily.observations.map(o=>o.observation_id).join("|")+id}
                    data={{type:"MultiPolygon",coordinates}} interactive={false} style={{color,weight:id==="water"?1:0,fillOpacity}}/>});
        }
    }
    const [advanced,setAdvanced] = useState(false);
    const simple = Boolean(daily?.observations) && !advanced;
    const rgb = items.find(item => item.rgb && item.id === photo);
    const photoOnly = !simple && Boolean(rgb);
    const visible = item => simple ? isSimpleMapItem(item) && (choices[item.id] ?? true) : photoOnly ? item.id === rgb.id || item.id === "aoi" :
        choices[item.id] ?? item.initial ?? (automaticIds?.includes(item.id) ?? false);


    return(
        <div className="om-body"><aside className="om-controls">{dateControls}
            <h3>{simple ? "Afișare pe hartă" : "Straturi pe hartă"}</h3>
            {daily?.observations && <button className="daily-mode" aria-pressed={advanced} onClick={()=>setAdvanced(!advanced)}>
                {advanced ? "Înapoi la detecții" : "Explorează straturile individuale"}</button>}
            {!simple && items.some(item => item.rgb) && <label className="om-photo">Imagine în culori naturale
                <select value={rgb?.id || ""} onChange={e => {setPhoto(e.target.value); setProductError("");}}>
                    <option value="">Hartă cu straturi</option>
                    {items.filter(item => item.rgb).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
            </label>}
            {loading && <p role="status">Se încarcă straturile hărții…</p>}
            {error && <p role="alert">{error}</p>}
            {productError && <p role="alert">{productError}</p>}
            {!loading && !roadAnalysisLayers.length && <p role="status">
                Analiza segmentelor de drum nu este disponibilă pentru rularea afișată.
            </p>}
            <div className="om-groups" aria-label="Straturile hărții">
                {Object.entries(layerGroups).map(([group,[title,legend]]) => {
                    const rows = sortLayers(items.filter(item => item.group === group && (!simple || isSimpleMapItem(item))));
                    if (!rows.length && (simple || group !== "depth")) return null;
                    return <details key={group} open={group === "flood" || (simple && group === "infrastructure") ? true : undefined}>
                        <summary className="cursor-pointer font-semibold">{title}
                            <span>{rows.filter(visible).length}/{rows.length}</span>
                        </summary>
                        {!simple && <p className="my-2 text-sm text-muted">{legend}</p>}
                        {!simple && group === "reference" && <a className="text-sm underline" href="https://mapping.emergency.copernicus.eu/activations/" target="_blank" rel="noreferrer">Catalogul activărilor Copernicus EMS ↗</a>}
                        {rows.length === 0 && <p className="my-2 text-sm text-muted">
                            Nu există un strat de adâncime publicat pentru această rulare.
                        </p>}
                        {rows.map(item => <label key={item.id} className="flex items-start gap-2 py-1 text-sm">
                            <input type="checkbox" disabled={photoOnly} checked={visible(item)} onChange={e => {
                                const checked = e.target.checked;
                                setProductError("");
                                setChoices(old => ({...old, [item.id]:checked}));
                            }}/>
                            {item.legendStyle && <span aria-hidden="true" className="mt-2 inline-block w-5 shrink-0"
                                style={{borderTop:`${item.legendStyle.weight}px ${item.legendStyle.dashArray ? "dashed" : "solid"} ${item.legendStyle.color}`}}/>}
                            {item.swatch && <i aria-hidden="true" className="map-swatch" style={{background:item.swatch}}/>}
                            {item.name}
                            {item.depthLegend && <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted">
                                <span>0 m</span>
                                <span aria-hidden="true" className="inline-block h-2 w-14 rounded"
                                    style={{background:"linear-gradient(to right, #64c8ff, #3264ff, #0000ff)"}}/>
                                <span>≥3 m</span>
                            </span>}
                        </label>)}
                    </details>;
                })}
            </div>
            </aside><div className="om-canvas">

            <div className="property-search">
                <label htmlFor="event-property-search">Caută client sau adresă</label>
                <input id="event-property-search" type="search" autoComplete="off" disabled={!propertySearchEnabled}
                    role="combobox" aria-autocomplete="list" aria-expanded={searchOpen}
                    aria-controls="event-property-search-results"
                    aria-activedescendant={searchOpen && flatResults[activeResult]
                        ? `event-property-search-option-${activeResult}` : undefined}
                    placeholder="Nume client, stradă sau localitate"
                    value={searchText}
                    onFocus={() => { if (searchResults.length || searchLoading || searchError) setSearchOpen(true); }}
                    onChange={event => {
                        setSearchText(event.target.value);
                        setSearchOpen(true);
                        setActiveResult(-1);
                    }}
                    onKeyDown={handleSearchKeyDown}/>
                {!propertySearchEnabled && <p className="property-search-note">
                    Căutarea este disponibilă membrilor firmei cu acces la portofoliul acestui eveniment.
                </p>}
                {searchOpen && <div id="event-property-search-results" className="property-search-results"
                    role="listbox" aria-label="Rezultatele căutării">
                    {searchLoading && <p role="status">Se caută…</p>}
                    {searchError && <p role="alert">{searchError}</p>}
                    {!searchLoading && !searchError && searchText.trim() && !flatResults.length &&
                        <p role="status">Nu există rezultate pentru această căutare.</p>}
                    {!searchLoading && searchResults.map(group => <section key={group.client.id}
                        aria-label={`Client ${group.client.name}`}>
                        <h4>{group.client.name}</h4>
                        {group.properties.map(property => {
                            const index = flatResults.findIndex(item => item.id === property.id);
                            const [statusText, statusClass] = exposureStatus[property.exposure?.status] ?? exposureStatus.no_data;
                            return <button type="button" role="option" key={property.id}
                                id={`event-property-search-option-${index}`}
                                aria-selected={index === activeResult}
                                className="property-search-option"
                                onMouseEnter={() => setActiveResult(index)}
                                onClick={() => selectSearchResult({...property, client: group.client})}>
                                <span className="property-search-option-title">{property.label}</span>
                                <span>{property.address || property.locality}</span>
                                <span className={`badge ${statusClass}`}>{statusText}</span>
                                {property.exposure?.flooded_ha != null && property.exposure?.analysed_ha != null &&
                                    <span className="property-search-areas">
                                        Inundată: {Number(property.exposure.flooded_ha).toLocaleString("ro-RO")} ha ·
                                        analizată: {Number(property.exposure.analysed_ha).toLocaleString("ro-RO")} ha
                                    </span>}
                                {property.outside_event_area && <span className="property-search-note">În afara zonei evenimentului</span>}
                                {property.approximate_location && <span className="property-search-note">Localizare aproximativă</span>}
                            </button>;
                        })}
                    </section>)}
                </div>}
            </div>
            <MapContainer
                bounds={polygonLeafletBounds(aoi) ?? DEFAULT_BOUNDS}
                scrollWheelZoom={false}
                className="om-leaflet"
            >
                <TileLayer
                    attribution={
                        floods.length > 0
                            ? "&copy; OpenStreetMap contributors | Flood data &copy; Copernicus EMS"
                            : "&copy; OpenStreetMap contributors"
                    }
                    url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />
                <SelectedPropertyViewport property={inspectedProperty} zoomTrigger={zoomTrigger}/>

                <Pane name="floodlens-valid-coverage" style={{zIndex:390, pointerEvents:"none"}}>
                    {items.filter(item => item.type === "valid_coverage" && visible(item)).map(item => <Fragment key={item.id}>{item.view}</Fragment>)}
                </Pane>
                {items.filter(item => item.type !== "valid_coverage" && visible(item)).map(item => <Fragment key={item.id}>{item.view}</Fragment>)}

                {properties.filter(property => (!photoOnly || property.id === inspectedProperty?.id) &&
                    (property.boundary_geojson || (property.latitude != null && property.longitude != null))).map(property => property.boundary_geojson ? (
                    <GeoJSON key={property.id + JSON.stringify(property.boundary_geojson)} data={property.boundary_geojson}
                        eventHandlers={{
                            click: () => {
                                setSelectedProperty?.(property);
                                setZoomTrigger(n => n + 1);
                            },
                        }}
                        style={property.id === inspectedProperty?.id
                            ? {color: "#d62828", weight: 3, fillOpacity: 0}
                            : {color: "#614582", weight: 2, fillOpacity: 0.06}}>
                        <Popup><strong>{property.company_clients?.name} · {property.name}</strong><p>{property.status}</p><p>{property.reason}</p></Popup>
                    </GeoJSON>
                ) : (
                    <CircleMarker key={property.id} center={[property.latitude, property.longitude]} radius={7}
                        eventHandlers={{
                            click: () => {
                                setSelectedProperty?.(property);
                                setZoomTrigger(n => n + 1);
                            },
                        }}
                        pathOptions={{ color: property.id === inspectedProperty?.id ? "#d62828" :
                            property.status === "Potențial afectată" ? "#b91c1c" : "#0f766e", weight: property.id === inspectedProperty?.id ? 4 : 2 }}>
                        <Popup><strong>{property.company_clients?.name} · {property.name}</strong>
                            <p>{addressOf(property)}</p><p>{property.status}</p></Popup>
                    </CircleMarker>
                ))}

                {inspectedProperty?.boundary_geojson && (
                    <Pane name="floodlens-selected-property" style={{zIndex: 450, pointerEvents: "none"}}>
                        {inspectedProperty.unknown?.length > 0 && (
                            <GeoJSON
                                key={`sel-unknown-${inspectedProperty.id}-${inspectedProperty.unknownHa}`}
                                data={{type: "MultiPolygon", coordinates: inspectedProperty.unknown}}
                                interactive={false}
                                style={{color: "#4b5563", weight: 1, dashArray: "4 4", fillColor: "#69747d", fillOpacity: 0.45}}
                            />
                        )}
                        {inspectedProperty.valid?.length > 0 && (
                            <GeoJSON
                                key={`sel-valid-${inspectedProperty.id}-${inspectedProperty.validHa}`}
                                data={{type: "MultiPolygon", coordinates: inspectedProperty.valid}}
                                interactive={false}
                                style={{color: "#3b82a6", weight: 1, fillColor: "#83b9d1", fillOpacity: 0.35}}
                            />
                        )}
                        {inspectedProperty.wet?.length > 0 && (
                            <GeoJSON
                                key={`sel-wet-${inspectedProperty.id}-${inspectedProperty.wetHa}`}
                                data={{type: "MultiPolygon", coordinates: inspectedProperty.wet}}
                                interactive={false}
                                style={{color: "#0b4f82", weight: 1.5, fillColor: "#126fae", fillOpacity: 0.8}}
                            />
                        )}
                        <GeoJSON
                            key={`sel-border-${inspectedProperty.id}`}
                            data={inspectedProperty.boundary_geojson}
                            interactive={false}
                            style={{color: "#d62828", weight: 3, fill: false}}
                        />
                    </Pane>
                )}
            </MapContainer>
            {inspectedProperty && (
                <section className="property-inspector" aria-label="Verificarea proprietății selectate">
                    <div className="property-inspector-head">
                        <div>
                            <div className="property-inspector-eyebrow">Verificare proprietate</div>
                            <h4>
                                {inspectedProperty.company_clients?.name ?? inspectedProperty.client?.name}
                                {(inspectedProperty.name ?? inspectedProperty.label) ? ` · ${inspectedProperty.name ?? inspectedProperty.label}` : ""}
                            </h4>
                            <p className="property-inspector-address">
                                {addressOf(inspectedProperty) || inspectedProperty.address || inspectedProperty.locality || "Adresă necompletată"}
                            </p>
                        </div>
                        <div className="property-inspector-actions">
                            <button type="button" className="btn btn-secondary btn-sm"
                                onClick={() => setZoomTrigger(n => n + 1)}>
                                Re-centrează
                            </button>
                            <button type="button" className="btn btn-secondary btn-sm"
                                onClick={() => setSelectedProperty?.(null)}>
                                Închide
                            </button>
                        </div>
                    </div>

                    <div className="property-inspector-status">
                        <span className={`badge ${
                            inspectedProperty.status === "Potențial afectată" ? "badge-danger" :
                            inspectedProperty.status === "Fără detecție" ? "badge-success" : "badge-warning"
                        }`}>
                            {inspectedProperty.status ?? "Analiză indisponibilă"}
                        </span>
                        {inspectedProperty.reason && <p>{inspectedProperty.reason}</p>}
                    </div>

                    {inspectedProperty.totalHa != null ? (
                        <div className="property-inspector-grid">
                            <div className="property-inspector-stat">
                                <span className="property-inspector-label">
                                    <i className="map-swatch" style={{background: "#126fae"}} aria-hidden="true"/>
                                    Apă detectată
                                </span>
                                <strong>{ha(inspectedProperty.wetHa)}</strong>
                                <small>{pct(inspectedProperty.wetHa, inspectedProperty.totalHa)} din parcelă</small>
                            </div>
                            <div className="property-inspector-stat">
                                <span className="property-inspector-label">
                                    <i className="map-swatch" style={{background: "#83b9d1"}} aria-hidden="true"/>
                                    Suprafață analizată
                                </span>
                                <strong>{ha(inspectedProperty.validHa)}</strong>
                                <small>{pct(inspectedProperty.validHa, inspectedProperty.totalHa)} din parcelă</small>
                            </div>
                            <div className="property-inspector-stat">
                                <span className="property-inspector-label">
                                    <i className="map-swatch" style={{background: "#69747d"}} aria-hidden="true"/>
                                    Date insuficiente
                                </span>
                                <strong>{ha(inspectedProperty.unknownHa)}</strong>
                                <small>{pct(inspectedProperty.unknownHa, inspectedProperty.totalHa)} din parcelă</small>
                            </div>
                            <div className="property-inspector-stat">
                                <span className="property-inspector-label">Suprafață totală</span>
                                <strong>{ha(inspectedProperty.totalHa)}</strong>
                                <small>Contur confirmat</small>
                            </div>
                        </div>
                    ) : (
                        <p className="property-inspector-note">
                            Proprietatea este salvată ca punct (fără contur de parcelă), deci analiza verifică dacă punctul se află în acoperirea validă și în zona cu apă detectată.
                        </p>
                    )}
                </section>
            )}
            </div>

        </div>
    );
}

export default EventMap;
