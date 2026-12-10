import {naturalColour} from "../utils/observationMap.mjs";
import { useState, useEffect } from "react";
import { GeoJSON, ImageOverlay } from "react-leaflet";
import { supabase } from "../config/supabase";
import { layerLabel } from "../utils/sentinelLabels";

export async function productUrl(layer, path) {
    if (!layer.privateProduct) return supabase.storage.from("public-demo-layers").getPublicUrl(path).data.publicUrl;
    const { data, error } = await supabase.storage.from("sentinel-products").createSignedUrl(path, 3600);
    if (error) throw error;
    return data.signedUrl;
}

export function ProductFile({ product }) {
    const [error,setError] = useState("");
    async function open() {
        setError("");
        try {
            const url = await productUrl(product, product.storage_path);
            const link = document.createElement("a");
            link.href=url; link.target="_blank"; link.rel="noopener noreferrer"; link.click();
        } catch {setError("Fișierul nu a putut fi deschis.");}
    }
    return <li className="grid gap-1"><span>{layerLabel(product)} · {product.format?.toUpperCase()}</span>
        {product.mask_source && product.observation_id && <small className="break-all">Observație: {product.observation_id}</small>}
        {product.storage_path && <button className="btn btn-secondary btn-sm justify-self-start" onClick={open}>Deschide fișierul</button>}
        {(product.warning || error) && <small>{error || product.warning}</small>}
    </li>;
}

export default function SentinelMapLayer({ layer, onError }) {
    const [asset,setAsset] = useState(null);
    useEffect(() => {
        const controller = new AbortController();
        const vector = layer.format === "geojson" || layer.kind === "geojson";
        async function load() {
            const url = await productUrl(layer, layer.preview_path || layer.storage_path);
            if (!vector) return {url};
            const response = await fetch(url,{signal:controller.signal});
            if (!response.ok) throw new Error();
            return {geo:await response.json()};
        }
        load().then(value => {if (!controller.signal.aborted) setAsset({...value, layer});})
            .catch(() => {if (!controller.signal.aborted) onError("Stratul selectat nu a putut fi încărcat.");});
        return () => controller.abort();
    },[layer,onError]);
    if (asset?.layer !== layer) return null;
    if (asset?.geo) {
        const kind=layer.layer_type;
        const color=kind === "buildings" ? "#805d44" : kind === "roads" ? "#5d6668" : kind.includes("coverage") ? "#21825d" : kind.includes("limitation") ? "#af731e" : "#126cbe";
        return <GeoJSON data={asset.geo} attribution={layer.source === "osm" ? layer.attribution : undefined} style={{color,weight:kind === "roads" ? 2 : 1,fillOpacity:0.31}}/>;
    }
    if (!asset?.url || !layer.bounds) return null;
    const [w,s,e,n]=layer.bounds;
    return <ImageOverlay url={asset.url} bounds={[[s,w],[n,e]]} opacity={naturalColour(layer) ? 1 : 0.83} zIndex={naturalColour(layer) ? 1 : 2}
        eventHandlers={{error:()=>onError("Imaginea selectată nu a putut fi încărcată.")}}/>;
}
