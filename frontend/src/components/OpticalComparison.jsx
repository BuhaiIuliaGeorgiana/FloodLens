import OpticalReading from "./OpticalReading";
import {useEffect,useMemo,useState} from "react";
import {productUrl} from "./SentinelMapLayer";
import {commonView,modes,opticalScenes} from "../utils/opticalScenes.mjs";
import {utcDay} from "../utils/observationMap.mjs";
import "../pages/landing.css";

const format = stamp => new Date(stamp).toLocaleString("ro-RO",{timeZone:"UTC"})+" UTC";
function SceneSelector({scene,options,onChange,title,event,quality}) {
    const day=utcDay(scene.stamp),start=utcDay(event.started_at),end=utcDay(event.ended_at);
    const period=start && day<start ? "Înainte de eveniment" : end && day>end ? "După eveniment" : start ? "În timpul evenimentului" : "Perioadă nespecificată";
    const meta=Object.values(quality?.scenes ?? {}).find(s=>s?.id===scene.sceneId);
    return <label className="field">{title}<select value={scene.id} onChange={e=>onChange(e.target.value)}>
        {options.map(s=><option key={s.id} value={s.id}>{format(s.stamp)} · {s.sceneId}</option>)}</select>
        <small>Sentinel-2 · {period}{Number.isFinite(meta?.cloud_cover_pct) && " · nori în scenă "+meta.cloud_cover_pct.toFixed(1)+"%"}</small></label>;
}

function Frame({left,right,split,setSplit}) {
    const [assets,setAssets]=useState(null);
    useEffect(()=>{
        let active=true;
        const fetchAsset=async p=>({base:await productUrl(p.layer,p.path),overlay:p.overlay && await productUrl(p.layer,p.overlay)});
        Promise.all((right?[left,right]:[left]).map(fetchAsset)).then(urls=>{if(active)setAssets({urls});})
            .catch(error=>{console.error("Optical preview",error);if(active)setAssets({error:true});});
        return ()=>{active=false;};
    },[left,right]);
    const view=commonView(right?[left,right]:[left]);
    if (!view) return <p>Scenele nu au suprafață comună.</p>;
    if (assets?.error) return <p role="alert">Imaginea nu a putut fi încărcată din arhivă.</p>;
    if (!assets) return <p role="status">Se încarcă imaginile…</p>;
    const {x,y,w,h}=view;
    return <div className="fl-swipe" style={{"--split":split+"%",height:"auto",width:"100%",maxWidth:(520*w/h)+"px",aspectRatio:w/h,marginInline:"auto"}}>
        {(right?[1,0]:[0]).map(i=>{
            const p=i?right:left;
            return <svg key={i} aria-hidden="true" className={!i && right?"fl-left":""} viewBox={[x,y,w,h].join(" ")} style={{position:"absolute",inset:0,width:"100%",height:"100%"}}>
                <rect x={x} y={y} width={w} height={h} fill="#dce7ed"/>
                {[assets.urls[i].base,assets.urls[i].overlay].filter(Boolean).map(url=><image key={url} x={p.x} y={p.y} width={p.w} height={p.h} href={url} preserveAspectRatio="none" onError={()=>setAssets({error:true})}/>)}
            </svg>;
        })}
        {right && <><i className="fl-divider" aria-hidden="true"><b>↔</b></i>
            <input type="range" min="0" max="100" value={split} aria-label="Poziția liniei de comparație" onChange={e=>setSplit(Number(e.target.value))}/></>}
    </div>;
}

export default function OpticalComparison({event,products,layers,quality}) {
    const scenes=useMemo(()=>opticalScenes(products,layers),[products,layers]);
    const [a,setA]=useState(""),[b,setB]=useState(""),[mode,setMode]=useState("rgb"),[split,setSplit]=useState(50);
    const left=scenes.find(s=>s.id===a) ?? scenes[0], others=scenes.filter(s=>s!==left);
    const right=others.find(s=>s.id===b) ?? others.at(-1);
    const incompatible=mode!=="rgb" && left?.index && right?.index && left.index.layer.palette!==right.index.layer.palette;
    const missing=[left,right].filter(s=>s && !s[mode]);
    return <section className="card grid gap-3"><h2>Compară observațiile Sentinel-2</h2>
        <p>Alege o scenă de referință și o observație din timpul sau de după eveniment. Deplasează linia pentru a urmări schimbările.</p>
        <div className="flex flex-wrap gap-2">{Object.entries(modes).map(([key,label])=><button type="button" className={key===mode?"btn":"btn btn-secondary"} aria-pressed={key===mode} key={key} onClick={()=>setMode(key)}>{label}</button>)}</div>
        {left && <div className="grid gap-3 sm:grid-cols-2"><SceneSelector title="Stânga" scene={left} options={scenes} onChange={setA} event={event} quality={quality}/>
            {right && <SceneSelector title="Dreapta" scene={right} options={others} onChange={setB} event={event} quality={quality}/>}</div>}
        {!left ? <p>Rularea nu conține previzualizări Sentinel-2 cu data și poziția cunoscute.</p> : incompatible ? <p>Paletele celor două produse diferă. Actualizează previzualizările arhivate pentru a compara indicii.</p> : missing.length ?
            <p role="status">{modes[mode]} · produs indisponibil pentru {missing.map(s=>format(s.stamp)).join(", ")}.</p> :
            <Frame key={[mode,left.id,right?.id].join("|")} left={left[mode]} right={right?.[mode]} split={split} setSplit={setSplit}/>}
        {left && !right && <p>O singură achiziție disponibilă.</p>}
        {mode==="rgb" ? <p>Culorile naturale arată vegetația, construcțiile, solul și apa vizibile la momentul trecerii satelitului.</p> :
            <div><p><strong>MNDWI = (Green − SWIR) / (Green + SWIR)</strong></p><p>Benzile verde și infraroșu de undă scurtă ajută la delimitarea apei. O valoare mai mare sugerează un semnal de apă mai puternic.</p>
            {mode==="water" && <p><strong style={{color:"#0c76be"}}>Albastru</strong> · apă detectată automat la MNDWI &gt; 0,1. Poate include lacuri și râuri permanente. Masca de inundație potențială verifică și creșterea indicelui față de referință.</p>}</div>}
        <OpticalReading left={left} right={right} mode={mode}/>
        <small>Gri deschis · fără observație validă. Norii și umbrele pot limita analiza. Verifică extinderea inundației, acoperirea validă și expunerea parcelei înainte de constatarea pe teren.</small>
    </section>;
}
