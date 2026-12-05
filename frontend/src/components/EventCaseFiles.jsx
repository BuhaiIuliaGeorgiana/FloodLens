import {useEffect,useRef,useState} from "react";
import {addNote,addPhoto,caseRegister,fieldNotes,fieldPhotos,openCase,photoUrl} from "../services/caseFileService";
import Icon from "./Icon";
const date = value => new Date(value).toLocaleString("ro-RO",{dateStyle:"medium",timeStyle:"short",timeZone:"Europe/Bucharest"});
function Detail({file}) {
    const [notes,setNotes]=useState([]),[photos,setPhotos]=useState([]);
    const [body,setBody]=useState(""),[image,setImage]=useState(null),[preview,setPreview]=useState(null);
    const [error,setError]=useState(""),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0),[loading,setLoading]=useState(true);
    const noteKey=useRef(null),photoKey=useRef(null),input=useRef(null),lock=useRef(false);
    useEffect(()=>{
        let stale=false;
        setLoading(true);
        Promise.all([fieldNotes(file.id),fieldPhotos(file.id)]).then(([n,p])=>{
            if(!stale){setNotes(n);setPhotos(p);}
        }).catch(e=>{if(!stale)setError(e.message);}).finally(()=>{if(!stale)setLoading(false);});
        return ()=>{stale=true;};
    },[file.id,revision]);
    async function perform(fn) {
        if(lock.current)return;
        lock.current=true;setBusy(true);setError("");
        try {await fn();} catch(e){setError(e.message);} finally{lock.current=false;setBusy(false);}
    }
    function saveNote(e) {
        e.preventDefault();
        perform(async()=>{
            noteKey.current ??= crypto.randomUUID();
            await addNote(file.id,noteKey.current,body.trim());
            setBody("");noteKey.current=null;setRevision(n=>n+1);
        });
    }
    function savePhoto(e) {
        e.preventDefault();
        perform(async()=>{
            photoKey.current ??= crypto.randomUUID();
            await addPhoto(file.id,photoKey.current,image);
            setImage(null);input.current.value="";photoKey.current=null;setRevision(n=>n+1);
        });
    }
    return <article className="case-detail">
        <small>Dosar {file.id.slice(0,8).toUpperCase()} · {date(file.created_at)}</small>
        <h3>{file.client_properties?.name}</h3><p>{file.client_properties?.company_clients?.name} · {file.client_properties?.locality}</p>
        {error && <p role="alert">{error} <button type="button" onClick={()=>{setError("");setRevision(n=>n+1);}}>Reîncarcă</button></p>}
        <h4>Observații de teren</h4>
        <form onSubmit={saveNote}><label className="field">Observație<textarea rows={3} maxLength={5000} required disabled={busy} value={body}
            onChange={e=>{setBody(e.target.value);noteKey.current=null;}}/></label>
            <button className="btn btn-sm" disabled={busy || !body.trim()}>Salvează observația</button></form>
        {loading && <p role="status">Se încarcă fișa…</p>}
        {notes.map(n=><div className="case-entry" key={n.id}><time>{date(n.created_at)}</time><p>{n.body}</p></div>)}
        <h4>Fotografii de teren</h4>
        <form onSubmit={savePhoto}><label className="field">Fotografie · JPG, PNG sau WebP, maximum 10 MB
            <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e=>{setImage(e.target.files[0]);photoKey.current=null;}}/></label>
            <button className="btn btn-secondary btn-sm" disabled={!image || busy}>Adaugă fotografia</button></form>
        {photos.map((p,i)=><button type="button" className="case-photo" key={p.name} disabled={busy}
            onClick={()=>perform(async()=>setPreview({url:await photoUrl(file.id,p.name),label:"Fotografie din "+date(p.created_at)}))}>
            <Icon name="layers" size={16}/> Fotografie {photos.length-i} · {date(p.created_at)}</button>)}
        {preview && <figure><img src={preview.url} alt={preview.label} onError={()=>{setPreview(null);setError("Fotografia nu s-a încărcat. Deschide-o din nou.");}}/>
            <figcaption>{preview.label} <button onClick={()=>setPreview(null)}>Închide</button></figcaption></figure>}
    </article>;
}

export default function EventCaseFiles({event}) {
    const [data,setData]=useState(null),[client,setClient]=useState(""),[property,setProperty]=useState("");
    const [active,setActive]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0);
    useEffect(()=>{
        let stale=false;
        caseRegister(event.id).then(result=>{if(!stale)setData(result);}).catch(e=>{if(!stale)setError(e.message);});
        return ()=>{stale=true;};
    },[event.id,revision]);
    const clients=new Map((data?.eligible ?? []).map(p=>[p.client_id,p.client_name]));
    const parcels=data?.eligible.filter(p=>p.client_id===client) ?? [];
    const file=data?.files.find(f=>f.id===active);
    async function open(e) {
        e.preventDefault();setBusy(true);setError("");
        try {const id=await openCase(event.id,property);setData(await caseRegister(event.id));setActive(id);}
        catch(err){setError(err.message);}finally{setBusy(false);}
    }
    return <section id="dosare" className="case-register">
        <header><h2>Dosarele evenimentului</h2>{data && <span>{data.files.length} {data.files.length===1 ? "dosar deschis" : "dosare deschise"}</span>}</header>
        {error && <p role="alert">{error} <button onClick={()=>{setError("");setRevision(v=>v+1);}}>Reîncearcă</button></p>}
        {!data && !error && <p role="status">Se încarcă registrul…</p>}
        {data && <div className="case-layout"><div><h3>Proprietăți în zonă</h3>
            {clients.size ? <form onSubmit={open}>
                <label className="field">Client<select required disabled={busy} value={client} onChange={e=>{setClient(e.target.value);setProperty("");}}>
                    <option value="">Alege clientul</option>{[...clients].map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
                <label className="field">Proprietate<select required disabled={!client || busy} value={property} onChange={e=>setProperty(e.target.value)}>
                    <option value="">Alege proprietatea</option>{parcels.map(p=><option key={p.property_id} value={p.property_id}>{p.property_name} · {p.locality}</option>)}</select></label>
                <button className="btn" disabled={busy || !property}><Icon name="briefcase" size={16}/>Deschide dosarul</button>
            </form> : <p>Nicio proprietate localizată a firmei nu intersectează zona evenimentului.</p>}
            {data.files.length>0 && <nav aria-label="Dosare deschise"><h4>Dosare deschise</h4>{data.files.map(f=>
                <button aria-pressed={active===f.id} key={f.id} onClick={()=>setActive(f.id)}>
                    <span>{f.client_properties?.company_clients?.name}<strong>{f.client_properties?.name}</strong></span><Icon name="arrowRight" size={17}/></button>)}</nav>}
        </div>{file ? <Detail key={file.id} file={file}/> : <div className="case-placeholder"><Icon name="briefcase" size={32}/><p>Alege un dosar sau deschide unul pentru o proprietate din zonă.</p></div>}</div>}
    </section>;
}
