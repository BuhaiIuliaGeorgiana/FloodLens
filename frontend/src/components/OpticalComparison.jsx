import { useEffect, useMemo, useState } from "react";
import PecheaComparison from "./PecheaComparison";
import { productUrl } from "./SentinelMapLayer";
import { naturalColour } from "../utils/observationMap.mjs";

const projectY = latitude => Math.log(Math.tan(Math.PI / 4 + latitude * Math.PI / 360)) * 180 / Math.PI;

function scenesOf(layers, products) {
    const scenes = new Map();
    for (const layer of [...products, ...layers]) {
        const path = layer.preview_path || layer.storage_path;
        if (!naturalColour(layer) || !path || !/\.png$/i.test(path) || !Array.isArray(layer.bounds)) continue;
        const [west,south,east,north] = layer.bounds;
        if (![west,south,east,north].every(Number.isFinite) || east <= west || north <= south || Math.abs(north)>=90 || Math.abs(south)>=90) continue;
        const stamp = layer.acquired_at?.replace(" ","T");
        const time = stamp && Date.parse(/Z$|[+-]\d\d:\d\d$/.test(stamp) ? stamp : stamp+"Z");
        const id = Number.isFinite(time) ? String(time) : layer.observation_id || layer.period || path;
        if (scenes.has(id)) continue;
        const label = Number.isFinite(time) ? new Date(time).toLocaleString("ro-RO",{timeZone:"UTC"})+" UTC" :
            ({before:"Înainte", during:"În timpul evenimentului", after:"După eveniment"}[layer.period] || id);
        scenes.set(id,{id,label,time,layer,path,x:west,y:-projectY(north),w:east-west,h:projectY(north)-projectY(south)});
    }
    const published = [...scenes.values()];
    // Older runs also publish an undated copy of the during RGB as an event layer.
    const datedDuring = published.some(s=>Number.isFinite(s.time) && s.layer.privateProduct && s.layer.period !== "before");
    return published.filter(s=>!(datedDuring && !Number.isFinite(s.time) && s.layer.period === "during")).sort((a,b)=>(a.time ?? Infinity)-(b.time ?? Infinity));
}

function Frame({left,right}) {
    const [split,setSplit] = useState(50);
    const [urls,setUrls] = useState(null);
    const [failed,setFailed] = useState(false);
    useEffect(()=>{
        let active=true;
        Promise.all([left,right].map(s=>productUrl(s.layer,s.path))).then(value=>{if(active)setUrls(value);})
            .catch(()=>{if(active)setFailed(true);});
        return ()=>{active=false;};
    },[left,right]);
    const x=Math.max(left.x,right.x), y=Math.max(left.y,right.y);
    const w=Math.min(left.x+left.w,right.x+right.w)-x, h=Math.min(left.y+left.h,right.y+right.h)-y;
    if (w<=0 || h<=0) return <p>Scenele selectate nu au o zonă comună.</p>;
    if (failed) return <p role="alert">Previzualizarea Sentinel-2 nu a putut fi încărcată.</p>;
    if (!urls) return <p role="status">Se încarcă imaginile…</p>;
    return <div className="fl-swipe" style={{"--split":split+"%"}}>
        {[right,left].map((s,i)=><svg key={i} className={i?"fl-left":""} aria-label={s.label} role="img"
            viewBox={[x,y,w,h].join(" ")} style={{position:"absolute",width:"100%",height:"100%"}}>
            <rect x={x} y={y} width={w} height={h} fill="#dce7ed"/>
            <image x={s.x} y={s.y} width={s.w} height={s.h} href={urls[i?0:1]} preserveAspectRatio="none" onError={()=>setFailed(true)}/>
        </svg>)}
        <i className="fl-divider" aria-hidden="true"><b>↔</b></i>
        <input type="range" min="0" max="100" value={split} aria-label="Poziția liniei de comparație" onChange={e=>setSplit(Number(e.target.value))}/>
    </div>;
}

function SingleScene({scene}) {
    const [url,setUrl] = useState("");
    const [failed,setFailed] = useState(false);
    useEffect(()=>{
        let active = true;
        productUrl(scene.layer,scene.path).then(value=>{if(active)setUrl(value);})
            .catch(()=>{if(active)setFailed(true);});
        return ()=>{active=false;};
    },[scene]);
    if (failed) return <p role="alert">Imaginea nu a putut fi încărcată.</p>;
    return <figure>{url && <img className="w-full max-h-[460px] object-contain" src={url} alt={"Imagine Sentinel-2 · "+scene.label} onError={()=>setFailed(true)}/>}
        <figcaption>{scene.label} · Pentru comparație mai trebuie o achiziție.</figcaption></figure>;
}

export default function OpticalComparison({event,products,layers}) {
    const scenes=useMemo(()=>scenesOf(layers,products),[layers,products]);
    const [leftId,setLeft]=useState(""), [rightId,setRight]=useState("");
    const left=scenes.find(s=>s.id===leftId) ?? scenes[0];
    const others=scenes.filter(s=>s!==left);
    const right=others.find(s=>s.id===rightId) ?? others.at(-1);
    if (!right && event.slug==="pechea-2024-09" && event.visibility==="public")
        return <div className="fl-public"><PecheaComparison/></div>;
    return <section className="card grid gap-3"><h2>Compară imaginile Sentinel-2</h2>
        {right ? <>
            <div className="grid gap-3 sm:grid-cols-2">{[[left,scenes,setLeft,"Imaginea din stânga"],[right,others,setRight,"Imaginea din dreapta"]].map(([value,options,set,label])=>
                <label key={label} className="field">{label}<select value={value.id} onChange={e=>set(e.target.value)}>
                    {options.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label>)}</div>
            <Frame key={left.path+"|"+right.path} left={left} right={right}/>
            <p className="text-sm text-muted">Culori naturale pe aceeași zonă. Deplasează linia sau folosește săgețile tastaturii.</p>
        </> : left ? <SingleScene key={left.path} scene={left}/> : <p>Nu sunt disponibile imagini în culori naturale pentru această rulare.</p>}
    </section>;
}
