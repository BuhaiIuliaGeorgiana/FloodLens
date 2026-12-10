import {displayError} from "../utils/displayError.mjs";
import PropertyEditor from "../components/PropertyEditor";
import { listProperties } from "../services/propertyService";
import { useEffect, useState } from "react";
import { useCompany } from "../hooks/useCompany";
import { getClients, addClient, updateClient, deleteClient, setClientArchived } from "../services/companyService";
import Icon from "../components/Icon";
import PageHeader from "../components/PageHeader";
import ImportExportModal from "../components/ImportExportModal";

const emptyClient={name:"",email:"",phone:""};

function ClientForm({initial,onSubmit,onCancel,busy}) {
    const [value,setValue]=useState(initial);
    const set=key=>e=>setValue({...value,[key]:e.target.value});
    return <form onSubmit={e=>{e.preventDefault();onSubmit(value);}} className="grid gap-4">
        <fieldset disabled={busy} className="fieldset">
            <label className="field">Nume client<input required maxLength={200} value={value.name} onChange={set("name")}/></label>
            <label className="field">Email<input type="email" maxLength={254} value={value.email ?? ""} onChange={set("email")}/></label>
            <label className="field">Telefon<input type="tel" maxLength={50} value={value.phone ?? ""} onChange={set("phone")}/></label>
        </fieldset>
        <div className="flex flex-wrap gap-2.5"><button className="btn" disabled={busy}>{initial.id ? "Salvează" : "Adaugă clientul"}</button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCancel}>Anulează</button></div>
    </form>;
}

function Clients({company,isAdmin}) {
    const [selected, setSelected] = useState(null);
    const [properties, setProperties] = useState(null);
    const [propertyError, setPropertyError] = useState("");
    async function reloadProperties() {
        const data = await listProperties(company.id, isAdmin);
        setProperties(data);
    }
    useEffect(() => {
        let ignore = false;
        listProperties(company.id, isAdmin).then(data => { if (!ignore) {setProperties(data);setPropertyError("");} })
            .catch(err => { if (!ignore) setPropertyError(displayError(err,"Proprietățile nu s-au încărcat. Reîncarcă pagina.")); });
        return () => { ignore = true; };
    }, [company.id, isAdmin]);
    const [rows,setRows]=useState(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
    const [editing,setEditing]=useState(null),[revision,setRevision]=useState(0),[query,setQuery]=useState("");
    const [portfolioModal,setPortfolioModal]=useState(false);
    const [sort,setSort]=useState("name");
    const [showArchived,setShowArchived]=useState(false);
    useEffect(()=>{let ignore=false;
        getClients(company.id, isAdmin).then(data=>{if(!ignore){setRows(data);setError("");}}).catch(err=>{if(!ignore)setError(displayError(err,"Lista clienților nu s-a încărcat. Reîncarcă pagina."));});
        return ()=>{ignore=true;};
    },[company.id,revision,isAdmin]);
    async function action(fn) {setBusy(true);setError("");
        try {
            await fn();setEditing(null);setRevision(n=>n+1);
            window.dispatchEvent(new CustomEvent("floodlens:portfolio-updated", {detail:{companyId:company.id}}));
        } catch(err) {
            setError(err.code === "23503" ? "Clientul are proprietăți asociate. Arhivează clientul pentru a păstra proprietățile și dosarele." : displayError(err,"Datele clientului nu s-au salvat. Verifică valorile și reîncearcă."));
        } finally {setBusy(false);}
    }
    const save=client=>action(()=>client.id ? updateClient(client.id,client) : addClient(company.id,client));
    const remove=client=>{ if(window.confirm(`Ștergi definitiv clientul ${client.name}?`)) action(()=>deleteClient(client.id)); };
    function toggleArchive(client) {
        const archived = !client.archived_at;
        if (!window.confirm(archived ? `Arhivezi clientul ${client.name}? Proprietățile nu vor mai apărea în analizele active, dar dosarele rămân accesibile.` : `Restaurezi clientul ${client.name}?`)) return;
        action(async()=>{ await setClientArchived(company.id, client.id, archived); setSelected(null); });
    }
    async function reloadPortfolio() {
        const [clientRows, propertyRows] = await Promise.all([getClients(company.id, isAdmin), listProperties(company.id, isAdmin)]);
        setRows(clientRows);
        setProperties(propertyRows);
    }
    const activeClient = rows?.find(row => row.id === selected);
    const activeRows = (rows ?? []).filter(row => !row.archived_at);
    const activeIds = new Set(activeRows.map(row => row.id));
    const activeProperties = (properties ?? []).filter(row => !row.archived_at && activeIds.has(row.client_id));
    const viewRows = (rows ?? []).filter(row => Boolean(row.archived_at) === showArchived);
    const normalize=v=>String(v??"").normalize("NFD").replace(/\p{M}/gu,"").toLocaleLowerCase("ro");
    const q=normalize(query.trim());
    const counts=new Map();for(const p of properties??[])if(!p.archived_at)counts.set(p.client_id,(counts.get(p.client_id)??0)+1);
    const visible=viewRows.filter(row=>!q || [row.name,row.email,row.phone].some(v=>normalize(v).includes(q)))
        .sort((a,b)=>{
            const delta=sort.startsWith("count")?(counts.get(a.id)??0)-(counts.get(b.id)??0):sort.startsWith("date")?String(a.created_at).localeCompare(String(b.created_at)):a.name.localeCompare(b.name,"ro");
            return (sort.endsWith("-desc")?-delta:delta)||a.name.localeCompare(b.name,"ro")||a.id.localeCompare(b.id);
        });
    return <><PageHeader eyebrow="Firmă" title={isAdmin ? "Gestionare clienți" : "Clienți"}
            description={isAdmin ? `Clienții firmei ${company.name}.` : `Clienții firmei ${company.name}. Doar administratorul îi poate modifica.`}>
            {isAdmin && !showArchived && !editing && <button className="btn" onClick={()=>setEditing(emptyClient)}><Icon name="plus" className="size-[18px]"/>Client nou</button>}
        </PageHeader>
        <div className="grid gap-5">
        {editing && <section className="card"><div className="card-header"><h2 className="card-title">{editing.id ? "Editare client" : "Client nou"}</h2></div>
            <ClientForm key={editing.id ?? "new"} initial={editing} onSubmit={save} onCancel={()=>setEditing(null)} busy={busy}/></section>}
        {(error || propertyError) && <p role="alert">{error || propertyError}</p>}
        {isAdmin && !showArchived && rows && properties && <button className="btn btn-secondary justify-self-start" onClick={()=>setPortfolioModal(true)}>
            Importă / exportă portofoliul
        </button>}
        {portfolioModal && rows && properties && <ImportExportModal companyId={company.id} clients={activeRows} properties={activeProperties}
            onClose={()=>setPortfolioModal(false)} onImported={reloadPortfolio}/>}
        {activeClient && properties && <PropertyEditor key={`${activeClient.id}:${Boolean(activeClient.archived_at)}`} client={activeClient}
            companyProperties={activeProperties} companyId={company.id} isAdmin={isAdmin && !activeClient.archived_at} rows={properties.filter(row => row.client_id === activeClient.id)}
            reload={reloadProperties}/>}
        <section className="card" aria-label="Lista clienților">
            <div className="card-header"><h2 className="card-title">{showArchived ? "Clienți arhivați" : "Lista clienților"} <span className="badge badge-muted align-middle">{viewRows.length}</span></h2>
                {isAdmin && <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>{setShowArchived(v=>!v);setSelected(null);setEditing(null);setPortfolioModal(false);setError("");}}>{showArchived ? "Clienți activi" : "Vezi arhiva"}</button>}
                <label className="field">Ordonează<select value={sort} onChange={e=>setSort(e.target.value)}>{Object.entries({name:"Nume A–Z","name-desc":"Nume Z–A",count:"Mai puține proprietăți","count-desc":"Mai multe proprietăți",date:"Clienți mai vechi","date-desc":"Clienți noi"}).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></label><input type="search" placeholder="Caută…" aria-label="Caută client" value={query} onChange={e=>setQuery(e.target.value)} className="max-w-60"/></div>
            {!rows ? (!error && <p className="loading">Se încarcă clienții…</p>) : visible.length===0
                ? <div className="empty">{rows.length===0 ? <><strong className="block text-deep-teal">Niciun client încă</strong>{isAdmin && "Adaugă primul client cu butonul „Client nou”."}</> : "Niciun rezultat."}</div>
                : <div className="overflow-x-auto"><table className="table">
                    <thead><tr><th>Nume</th><th>Email</th><th>Telefon</th>{isAdmin && <th><span className="sr-only">Acțiuni</span></th>}</tr></thead>
                    <tbody>{visible.map(row=><tr key={row.id}>
                        <td><button className="btn btn-secondary btn-sm" onClick={() => setSelected(row.id)}>{row.name} · Proprietăți</button></td>
                        <td>{row.email ? <a href={`mailto:${row.email}`}>{row.email}</a> : <span className="text-muted">–</span>}</td>
                        <td>{row.phone ? <a href={`tel:${row.phone}`}>{row.phone}</a> : <span className="text-muted">–</span>}</td>
                        {isAdmin && <td className="whitespace-nowrap text-right [&>*+*]:ml-1.5">
                            {!row.archived_at && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>setEditing(row)}>Editează</button>}
                            <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>toggleArchive(row)}>{row.archived_at ? "Restaurează" : "Arhivează"}</button>
                            <button className="btn btn-danger btn-sm" disabled={busy} onClick={()=>remove(row)}>Șterge</button></td>}
                    </tr>)}</tbody></table></div>}
        </section></div></>;
}

export default function ClientsPage() {
    const {company,isAdmin}=useCompany();
    return <Clients key={company.id} company={company} isAdmin={isAdmin}/>;
}
