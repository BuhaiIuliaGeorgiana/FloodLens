import { useState } from "react";
import { LayerGroup, LayersControl } from "react-leaflet";
import SentinelMapLayer from "./SentinelMapLayer";
import { layerLabel } from "../utils/sentinelLabels";

export default function ProductOverlay({ product, reportError }) {
    const [active, setActive] = useState(false);
    const label = layerLabel(product).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    return <LayersControl.Overlay name={label}>
        <LayerGroup eventHandlers={{add: () => setActive(true), remove: () => setActive(false)}}>
            {active && <SentinelMapLayer layer={product} onError={reportError}/>}
        </LayerGroup>
    </LayersControl.Overlay>;
}
