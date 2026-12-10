import {naturalColour, utcDay} from "./observationMap.mjs";

export const modes = {rgb:"Imagine în culori naturale (RGB)", index:"Indice MNDWI", water:"MNDWI + apă detectată"};
const mercator = lat => Math.log(Math.tan(Math.PI/4 + lat*Math.PI/360))*180/Math.PI;

export function opticalScenes(products, layers) {
    const scenes = new Map();
    for (const layer of [...products,...layers]) {
        if (layer.source !== "sentinel2" || !utcDay(layer.acquired_at)) continue;
        const path = layer.preview_path || layer.storage_path;
        const kind = naturalColour(layer) ? "rgb" : layer.privateProduct && layer.layer_type === "mndwi" ? "index" : null;
        if (!kind || !/\.png$/i.test(path || "") || !Array.isArray(layer.bounds)) continue;
        const [w,s,e,n] = layer.bounds;
        if (![w,s,e,n].every(Number.isFinite) || w>=e || s>=n || s<=-90 || n>=90) continue;
        let stamp = layer.acquired_at.replace(" ","T");
        if (!/(Z|[+-]\d\d:\d\d)$/i.test(stamp)) stamp += "Z";
        const id = JSON.stringify([layer.observation_id ?? "",Date.parse(stamp)]);
        const scene = scenes.get(id) ?? {id,stamp,sceneId:layer.observation_id};
        scene[kind] ??= {layer,path,x:w,y:-mercator(n),w:e-w,h:mercator(n)-mercator(s)};
        if (kind==="index" && layer.water_preview_path) scene.water = {...scene.index,overlay:layer.water_preview_path};
        scenes.set(id,scene);
    }
    return [...scenes.values()].sort((a,b)=>Date.parse(a.stamp)-Date.parse(b.stamp));
}
export function commonView(items) {
    const x=Math.max(...items.map(p=>p.x)), y=Math.max(...items.map(p=>p.y));
    const w=Math.min(...items.map(p=>p.x+p.w))-x, h=Math.min(...items.map(p=>p.y+p.h))-y;
    return w>0 && h>0 ? {x,y,w,h} : null;
}
