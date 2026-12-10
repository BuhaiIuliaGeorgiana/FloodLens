import {displayError} from "../utils/displayError.mjs";
import {useCaseFilters} from "./CaseFilters";
import {useEffect,useRef,useState} from "react";
import {addNote,addPhoto,caseRegister,fieldNotes,fieldPhotos,openCase,photoUrl} from "../services/caseFileService";
import {caseReportCandidates,downloadCaseReport} from "../services/caseReportService";
import {sourceName,utc} from "../utils/caseReport/data.mjs";
import {ha} from "../utils/propertyExposure.mjs";
import Icon from "./Icon";
const date = value => new Date(value).toLocaleString("ro-RO",{dateStyle:"medium",timeStyle:"short",timeZone:"Europe/Bucharest"});
function ReportPanel({event,file,disabled}) {
    const [data,setData]=useState(null),[selected,setSelected]=useState("");
    const [status,setStatus]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false);
    async function run(fn,label) {
        setBusy(true);setError("");setStatus(label);
        try {await fn();} catch(e){setError(displayError(e,"Datele dosarului nu au putut fi încărcate sau salvate. Reîncearcă operația."));} finally{setBusy(false);setStatus("");}
    }
    const prepare=()=>run(async()=>{const result=await caseReportCandidates(event,file);setData(result);setSelected(result.defaultKey);},"Se analizează observațiile…");
    const download=()=>run(()=>downloadCaseReport({event,file,...data,selectedKey:selected,onProgress:setStatus}),"Se pregătește raportul…");
    return <div className="case-report">
        <div className="field-section-title"><h4>Raport PDF</h4></div>
        {!data ? <button className="btn btn-secondary btn-sm" disabled={busy || disabled} onClick={prepare}><Icon name="chart" size={16}/>Pregătește raportul</button> : <>
            {data.candidates.length ? <label className="field">Observație în timpul inundației<select disabled={busy} value={selected} onChange={e=>{setSelected(e.target.value);setError("");}}>
                {data.candidates.map((c,i)=><option key={c.pair.key} value={c.pair.key}>
                    {[sourceName(c.pair.source),utc(c.pair.acquired_at),c.error ? "straturi indisponibile" : c.result.status,
                        c.result?.wetHa>0 && "apă "+ha(c.result.wetHa),i===0 && "recomandat"].filter(Boolean).join(" · ")}</option>)}
            </select></label> : <p className="field-empty">Nu există observații procesate. Raportul va arăta ce date lipsesc.</p>}
            <button className="btn btn-sm" disabled={busy} onClick={download}><Icon name="arrowRight" size={16}/>Descarcă raportul PDF</button></>}
        {status && <p role="status">{status}</p>}
        {error && <p role="alert">{error}</p>}
    </div>;
}

function Detail({event,file}) {
    const [editor,setEditor]=useState(null);
    const [notes,setNotes]=useState([]),[photos,setPhotos]=useState([]);
    const [body,setBody]=useState(""),[image,setImage]=useState(null),[preview,setPreview]=useState(null);
    const [error,setError]=useState(""),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0),[loading,setLoading]=useState(true);
    const noteKey=useRef(null),photoKey=useRef(null),input=useRef(null),lock=useRef(false);
    useEffect(()=>{
        let stale=false;
        setLoading(true);
        Promise.all([fieldNotes(file.id),fieldPhotos(file.id)]).then(([n,p])=>{
            if(!stale){setNotes(n);setPhotos(p);setError("");}
        }).catch(e=>{if(!stale)setError(displayError(e,"Datele dosarului nu au putut fi încărcate sau salvate. Reîncearcă operația."));}).finally(()=>{if(!stale)setLoading(false);});
        return ()=>{stale=true;};
    },[file.id,revision]);
    async function perform(fn) {
        if(lock.current)return;
        lock.current=true;setBusy(true);setError("");
        try {await fn();} catch(e){setError(displayError(e,"Datele dosarului nu au putut fi încărcate sau salvate. Reîncearcă operația."));} finally{lock.current=false;setBusy(false);}
    }
    function saveNote(e) {
        e.preventDefault();
        perform(async()=>{
            noteKey.current ??= crypto.randomUUID();
            await addNote(file.id,noteKey.current,body.trim());
            setEditor(null);setBody("");noteKey.current=null;setRevision(n=>n+1);
        });
    }
    function savePhoto(e) {
        e.preventDefault();
        perform(async()=>{
            photoKey.current ??= crypto.randomUUID();
            await addPhoto(file.id,photoKey.current,image);
            setEditor(null);setImage(null);input.current.value="";photoKey.current=null;setRevision(n=>n+1);
        });
    }
    return <article className="case-detail">
        <header className="folder-head"><span>Dosar / {file.id.slice(0,8).toUpperCase()}</span>
            <time>{date(file.created_at)}</time></header>
        <h3>{file.client_properties?.name}</h3>
        <dl className="folder-meta"><div><dt>Client</dt><dd>{file.client_properties?.company_clients?.name}</dd></div>
            <div><dt>Localitate</dt><dd>{file.client_properties?.locality}</dd></div></dl>
        <ReportPanel event={event} file={file} disabled={busy}/>
        {error && <p role="alert">{error} <button type="button" onClick={()=>{setError("");setRevision(n=>n+1);}}>Reîncarcă</button></p>}
        <div className="field-actions"><button className="btn btn-sm" aria-expanded={editor==="note"} disabled={busy}
            onClick={()=>setEditor(editor==="note"?null:"note")}><Icon name="edit" size={16}/>Notează observație</button>
            <button className="btn btn-secondary btn-sm" aria-expanded={editor==="photo"} disabled={busy}
            onClick={()=>{setEditor(editor==="photo"?null:"photo");setImage(null);photoKey.current=null;}}><Icon name="plus" size={16}/>Încarcă fotografie</button></div>
        {editor==="note" && <form onSubmit={saveNote}><label className="field">Observație<textarea rows={3} maxLength={5000} required disabled={busy} value={body}
            onChange={e=>{setBody(e.target.value);noteKey.current=null;}}/></label>
            <button className="btn btn-sm" disabled={busy || !body.trim()}>Salvează observația</button></form>}
        {loading && <p role="status">Se încarcă fișa…</p>}
        {editor==="photo" && <form onSubmit={savePhoto}><label className="field">Fotografie · JPG, PNG sau WebP, maximum 10 MB
            <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e=>{setImage(e.target.files[0]);photoKey.current=null;}}/></label>
            <button className="btn btn-secondary btn-sm" disabled={!image || busy}>Adaugă fotografia</button></form>}
        <div className="field-section-title"><h4>Observații de teren</h4><span>{notes.length}</span></div>
        {!loading && !error && !notes.length && <p className="field-empty">Nicio observație înregistrată.</p>}
        {notes.map(n=><div className="case-entry" key={n.id}><time>{date(n.created_at)}</time><p>{n.body}</p></div>)}
        <div className="field-section-title"><h4>Fotografii</h4><span>{photos.length}</span></div>
        {!loading && !error && !photos.length && <p className="field-empty">Nicio fotografie încărcată.</p>}
        {photos.map((p,i)=><button type="button" className="case-photo" key={p.name} disabled={busy}
            onClick={()=>perform(async()=>setPreview({url:await photoUrl(file.id,p.name),label:"Fotografie din "+date(p.created_at)}))}>
            <Icon name="layers" size={16}/> Fotografie {photos.length-i} · {date(p.created_at)}</button>)}
        {preview && <figure><img src={preview.url} alt={preview.label} onError={()=>{setPreview(null);setError("Fotografia nu s-a încărcat. Deschide-o din nou.");}}/>
            <figcaption>{preview.label} <button onClick={()=>setPreview(null)}>Închide</button></figcaption></figure>}
    </article>;
}

export default function EventCaseFiles({event,exposures}) {
    const [data,setData]=useState(null),[client,setClient]=useState(""),[property,setProperty]=useState("");
    const [clientLimit,setClientLimit]=useState(5);
    const [active,setActive]=useState(() => new URLSearchParams(window.location.search).get("dosar") || ""),[error,setError]=useState(""),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0);
    useEffect(()=>{
        let stale=false;
        caseRegister(event.id).then(result=>{if(!stale){setData(result);setError("");}}).catch(e=>{if(!stale)setError(displayError(e,"Datele dosarului nu au putut fi încărcate sau salvate. Reîncearcă operația."));});
        return ()=>{stale=true;};
    },[event.id,revision]);
    const requested = new URLSearchParams(window.location.search).get("dosar");
    const detailRef = useRef(null);
    const openedRequest = useRef("");
    useEffect(() => {
        if (requested && requested !== openedRequest.current && data?.files.some(f=>f.id===requested)) {
            openedRequest.current = requested;
            setActive(requested);
            detailRef.current?.scrollIntoView({block:"start"});
        }
    },[requested,data]);
    const clients=new Map((data?.eligible ?? []).map(p=>[p.client_id,p.client_name]));
    const parcels=data?.eligible.filter(p=>p.client_id===client) ?? [];
    const {matches,controls}=useCaseFilters(data?.files,event.title,exposures);
    const file=matches.find(f=>f.id===active) ?? matches[0];
    const [creating,setCreating]=useState(false);
    const showForm=creating || !data?.files.length;
    async function open(e) {
        e.preventDefault();setBusy(true);setError("");
        try {const id=await openCase(event.id,property);setData(await caseRegister(event.id));setActive(id);setCreating(false);}
        catch(err){setError(displayError(err,"Dosarul nu a putut fi deschis. Verifică accesul și reîncearcă."));}finally{setBusy(false);}
    }
    return <section ref={detailRef} id="dosare" className="case-register">
        <header className="register-head"><div><span className="register-location">{event.locality ?? event.title}</span>
            <h2>Dosare de teren</h2></div>
            {data && <div className="register-total"><strong>{String(data.files.length).padStart(2,"0")}</strong><span>{data.files.length===1?"dosar deschis":"dosare deschise"}</span></div>}</header>
        {error && <p role="alert">{error} <button onClick={()=>{setError("");setRevision(v=>v+1);}}>Reîncearcă</button></p>}
        {!data && !error && <p role="status">Se încarcă registrul…</p>}
        {data && <div className="case-layout"><div className="case-index"><div className="field-section-title"><h3>Registru</h3>
            {clients.size>0 && data.files.length>0 && <button className="index-new" aria-expanded={creating} onClick={()=>setCreating(!creating)}><Icon name={creating?"close":"plus"} size={16}/>{creating?"Închide":"Deschide dosar"}</button>}</div>
            {showForm && <>
            {clients.size ? <form onSubmit={open}>
                <label className="field">Client<select required disabled={busy} value={client} onChange={e=>{setClient(e.target.value);setProperty("");}}>
                    <option value="">Alege clientul</option>{[...clients].slice(0,clientLimit).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
                {clients.size > clientLimit && <button type="button" className="btn btn-secondary btn-sm" onClick={()=>setClientLimit(clientLimit+5)}>Mai mulți clienți ({clientLimit}/{clients.size})</button>}
                <label className="field">Proprietate<select required disabled={!client || busy} value={property} onChange={e=>setProperty(e.target.value)}>
                    <option value="">Alege proprietatea</option>{parcels.map(p=><option key={p.property_id} value={p.property_id}>{p.property_name} · {p.locality}</option>)}</select></label>
                <button className="btn" disabled={busy || !property}><Icon name="briefcase" size={16}/>Deschide dosarul</button>
            </form> : <p>Nicio proprietate localizată a firmei nu intersectează zona evenimentului.</p>}</>}
            {controls}{matches.length>0 && <nav aria-label="Dosare deschise">{matches.map(f=>
                <button aria-pressed={file?.id===f.id} key={f.id} onClick={()=>setActive(f.id)}>
                    <span>{f.client_properties?.company_clients?.name}<strong>{f.client_properties?.name}</strong></span><Icon name="arrowRight" size={17}/></button>)}</nav>}
        </div>{file ? <Detail key={file.id} event={event} file={file}/> : <div className="case-placeholder"><Icon name="briefcase" size={32}/><p>Alege un dosar sau deschide unul pentru o proprietate din zonă.</p></div>}</div>}
    </section>;
}
