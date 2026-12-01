import SentinelMapLayer from "./SentinelMapLayer";
import { layerGroups, mapLayerGroup } from "../utils/mapLayers.mjs";
import { Fragment } from "react";
import { layerLabel } from "../utils/sentinelLabels";
import { CircleMarker, Popup } from "react-leaflet";
import { addressOf } from "../services/propertyService";
import { useState, useEffect } from "react";
import {
    MapContainer,
    TileLayer,
    GeoJSON,
    ImageOverlay,
} from "react-leaflet";

import { supabase } from "../config/supabase";
import { polygonLeafletBounds } from "../utils/geo";
import "leaflet/dist/leaflet.css";

// Used only when an event has no zone saved
const DEFAULT_BOUNDS = [[43.6, 20.2], [48.3, 29.7]];

// One color per EMS date, from the earliest to the latest
const EMS_COLORS = ["#f4a261", "#d62828", "#6a0dad", "#2a9d8f"];

// Download a GeoJSON file from Supabase Storage
async function loadGeoJson(storagePath){
    const result = supabase.storage
        .from("public-demo-layers")
        .getPublicUrl(storagePath);

    const response = await fetch(result.data.publicUrl);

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
        return "unknown date";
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
function EventMap({ aoi, roadsLayer, emsLayers, imageLayers = [], mapProducts = [], properties = [] }){
    const [productError,setProductError] = useState("");
    const [roads,setRoads] = useState(null);
    const [floods,setFloods] = useState([]);
    const [loading,setLoading] = useState(true);
    const [error,setError] = useState("");

    useEffect(() => {
        let ignore = false;

        async function loadLayers(){
            setLoading(true);
            setError("");
            setRoads(null);
            setFloods([]);

            try{
                // Download roads and all EMS files at the same time.
                // Satellite PNGs are loaded separately by ImageOverlay.
                const [roadsData, ...emsData] = await Promise.all([
                    roadsLayer
                        ? loadGeoJson(roadsLayer.storage_path)
                        : null,

                    ...emsLayers.map(
                        (layer) => loadGeoJson(layer.storage_path)
                    )
                ]);

                if(!ignore){
                    setRoads(roadsData);

                    setFloods(
                        emsLayers.map((layer, index) => ({
                            layer,
                            data: emsData[index]
                        }))
                    );
                }

            }catch(err){
                if(!ignore){
                    setError(err.message);
                }
            }finally{
                if(!ignore){
                    setLoading(false);
                }
            }
        }

        loadLayers();

        return () => {
            ignore = true;
        };

    }, [roadsLayer, emsLayers]);





    const [choices, setChoices] = useState({});
    const items = [];
    if (aoi) items.push({id:"aoi", group:"reference", name:"Zona evenimentului", initial:true,
        view:<GeoJSON data={aoi} style={{color:"#243F43",weight:2,dashArray:"6 4",fill:false}}/>});
    for (const layer of imageLayers) {
        const [w,s,e,n] = layer.bounds;
        const { data } = supabase.storage.from("public-demo-layers").getPublicUrl(layer.storage_path);
        items.push({id:"image:"+layer.id, group:mapLayerGroup(layer), name:layerLabel(layer),
            view:<ImageOverlay url={data.publicUrl} bounds={[[s,w],[n,e]]} opacity={0.8} zIndex={1} attribution="Copernicus Sentinel data"/>});
    }
    for (const product of mapProducts) {
        items.push({id:"product:"+product.storage_path, group:mapLayerGroup(product), name:layerLabel(product),
            view:<SentinelMapLayer layer={product} onError={setProductError}/>});
    }
    if (roads) items.push({id:"roads", group:"infrastructure", name:"Drumuri (OpenStreetMap)", initial:true,
        view:<GeoJSON data={roads} style={{color:"#0077cc",weight:2}}/>});
    floods.forEach(({layer,data},i) => items.push({id:"ems:"+layer.id, group:"reference",
        name:`Referință EMS · ${formatDate(layer.acquired_at)}`, initial:i === floods.length-1,
        view:<GeoJSON data={data} style={{color:EMS_COLORS[i % EMS_COLORS.length],weight:1,fillOpacity:0.4}}
            onEachFeature={bindFloodPopup}/>}));
    const visible = item => choices[item.id] ?? item.initial ?? false;

    return(
        <section className="card">
            <div className="card-header"><h2 className="card-title">Harta evenimentului</h2>

            {roads && (
                <span className="badge badge-muted"><span>{roads.features.length}</span> segmente de drum</span>
            )}
            </div>

            {loading && <p role="status">Se încarcă straturile de referință…</p>}
            {error && <p role="alert">{error}</p>}
            {productError && <p role="alert">{productError}</p>}
            <div className="mb-3 grid gap-2 sm:grid-cols-2" aria-label="Straturile hărții">
                {Object.entries(layerGroups).map(([group,[title,legend]]) => {
                    const rows = items.filter(item => item.group === group);
                    if (!rows.length) return null;
                    return <details key={group} className="rounded-lg border border-line p-2">
                        <summary className="cursor-pointer font-semibold">{title} ({rows.filter(visible).length}/{rows.length})</summary>
                        <p className="my-2 text-sm text-muted">{legend}</p>
                        {rows.map(item => <label key={item.id} className="flex items-start gap-2 py-1 text-sm">
                            <input type="checkbox" checked={visible(item)} onChange={e => {
                                const checked = e.target.checked;
                                setChoices(old => ({...old, [item.id]:checked}));
                            }}/>{item.name}
                        </label>)}
                    </details>;
                })}
            </div>
            <div className="overflow-hidden rounded-xl border border-line">

            <MapContainer
                bounds={polygonLeafletBounds(aoi) ?? DEFAULT_BOUNDS}
                scrollWheelZoom={false}
                style={{height: "520px", width: "100%"}}
            >
                <TileLayer
                    attribution={
                        floods.length > 0
                            ? "&copy; OpenStreetMap contributors | Flood data &copy; Copernicus EMS"
                            : "&copy; OpenStreetMap contributors"
                    }
                    url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />

                {items.filter(visible).map(item => <Fragment key={item.id}>{item.view}</Fragment>)}

                {properties.filter(property => property.latitude != null && property.longitude != null).map(property => (
                    <CircleMarker key={property.id} center={[property.latitude, property.longitude]} radius={7}
                        pathOptions={{ color: property.status === "Potențial afectată" ? "#b91c1c" : "#0f766e" }}>
                        <Popup><strong>{property.company_clients?.name} · {property.name}</strong>
                            <p>{addressOf(property)}</p><p>{property.status}</p></Popup>
                    </CircleMarker>
                ))}
            </MapContainer>
            </div>

            <div className="mt-4 grid gap-1.5 text-sm text-muted">

            {roads && (
                <p>
                    Liniile albastre reprezintă drumuri cartografiate,
                    nu avarii confirmate.
                </p>
            )}

            {imageLayers.length > 0 && (
                <p>
                    Activează o previzualizare satelitară din controalele hărții.
                    Culorile depind de banda sau indicele afișat
                    și nu confirmă singure prezența inundației.
                </p>
            )}

            {floods.length > 0 && (
                <p>
                    Poligoanele colorate sunt zone inundate cartografiate de Copernicus EMS.
                    Lipsa unui poligon în afara acoperirii cartografiate
                    nu înseamnă că nu a existat inundație.
                </p>
            )}
            </div>
        </section>
    );
}

export default EventMap;