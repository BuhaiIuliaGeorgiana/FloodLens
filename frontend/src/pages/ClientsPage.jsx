import PropertyEditor from "../components/PropertyEditor";
import { listProperties, addressOf } from "../services/propertyService";
import { downloadWorkbook } from "../services/reportService";
import { useEffect, useState } from "react";
import { useCompany } from "../hooks/useCompany";
import { getClients, addClient, updateClient, deleteClient } from "../services/companyService";
import Icon from "../components/Icon";
import PageHeader from "../components/PageHeader";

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
        const data = await listProperties(company.id);
        setProperties(data);
    }
    useEffect(() => {
        let ignore = false;
        listProperties(company.id).then(data => { if (!ignore) setProperties(data); })
            .catch(err => { if (!ignore) setPropertyError(err.message); });
        return () => { ignore = true; };
    }, [company.id]);
    const [rows,setRows]=useState(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
    const [editing,setEditing]=useState(null),[revision,setRevision]=useState(0),[query,setQuery]=useState("");
    useEffect(()=>{let ignore=false;
        getClients(company.id).then(data=>{if(!ignore)setRows(data);}).catch(err=>{if(!ignore)setError(err.message);});
        return ()=>{ignore=true;};
    },[company.id,revision]);
    async function action(fn) {setBusy(true);setError("");
        try {await fn();setEditing(null);setRevision(n=>n+1);}catch(err){setError(err.code === "23503" ? "Șterge întâi proprietățile asociate acestui client." : err.message);}finally{setBusy(false);}}
    const save=client=>action(()=>client.id ? updateClient(client.id,client) : addClient(company.id,client));
    const remove=client=>{ if(window.confirm(`Ștergi clientul ${client.name}?`)) action(()=>deleteClient(client.id)); };
    async function exportClients() {
        try {
            const records = rows.flatMap(client => {
                const owned = properties.filter(property => property.client_id === client.id);
                return (owned.length ? owned : [null]).map(property => [
                    client.name, client.email, client.phone, property?.name,
                    property ? addressOf(property) : "", property?.latitude, property?.longitude,
                ]);
            });
            await downloadWorkbook("clienti.xlsx", ["Client", "Email", "Telefon", "Proprietate", "Adresă", "Latitudine", "Longitudine"], records);
        } catch (err) {
            setError(err.message);
        }
    }
    const activeClient = rows?.find(row => row.id === selected);
    const q=query.trim().toLowerCase();
    const visible=(rows ?? []).filter(row=>!q || [row.name,row.email,row.phone].some(v=>v?.toLowerCase().includes(q)))
        .sort((a,b)=>a.name.localeCompare(b.name,"ro"));
    return <><PageHeader eyebrow="Firmă" title={isAdmin ? "Gestionare clienți" : "Clienți"}
            description={isAdmin ? `Clienții firmei ${company.name}.` : `Clienții firmei ${company.name}. Doar administratorul îi poate modifica.`}>
            {isAdmin && !editing && <button className="btn" onClick={()=>setEditing(emptyClient)}><Icon name="plus" className="size-[18px]"/>Client nou</button>}
        </PageHeader>
        <div className="grid gap-5">
        {editing && <section className="card"><div className="card-header"><h2 className="card-title">{editing.id ? "Editare client" : "Client nou"}</h2></div>
            <ClientForm key={editing.id ?? "new"} initial={editing} onSubmit={save} onCancel={()=>setEditing(null)} busy={busy}/></section>}
        {(error || propertyError) && <p role="alert">{error || propertyError}</p>}
        {rows && properties && <button className="btn btn-secondary justify-self-start" onClick={exportClients}>Exportă Excel</button>}
        {activeClient && properties && <PropertyEditor key={activeClient.id} client={activeClient}
            companyProperties={properties} companyId={company.id} isAdmin={isAdmin} rows={properties.filter(row => row.client_id === activeClient.id)}
            reload={reloadProperties}/>}
        <section className="card" aria-label="Lista clienților">
            <div className="card-header"><h2 className="card-title">Lista clienților <span className="badge badge-muted align-middle">{rows?.length ?? 0}</span></h2>
                <input type="search" placeholder="Caută…" aria-label="Caută client" value={query} onChange={e=>setQuery(e.target.value)} className="max-w-60"/></div>
            {!rows ? (!error && <p className="loading">Se încarcă clienții…</p>) : visible.length===0
                ? <div className="empty">{rows.length===0 ? <><strong className="block text-deep-teal">Niciun client încă</strong>{isAdmin && "Adaugă primul client cu butonul „Client nou”."}</> : "Niciun rezultat."}</div>
                : <div className="overflow-x-auto"><table className="table">
                    <thead><tr><th>Nume</th><th>Email</th><th>Telefon</th>{isAdmin && <th><span className="sr-only">Acțiuni</span></th>}</tr></thead>
                    <tbody>{visible.map(row=><tr key={row.id}>
                        <td><button className="btn btn-secondary btn-sm" onClick={() => setSelected(row.id)}>{row.name} · Proprietăți</button></td>
                        <td>{row.email ? <a href={`mailto:${row.email}`}>{row.email}</a> : <span className="text-muted">–</span>}</td>
                        <td>{row.phone ? <a href={`tel:${row.phone}`}>{row.phone}</a> : <span className="text-muted">–</span>}</td>
                        {isAdmin && <td className="whitespace-nowrap text-right [&>*+*]:ml-1.5">
                            <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>setEditing(row)}>Editează</button>
                            <button className="btn btn-danger btn-sm" disabled={busy} onClick={()=>remove(row)}>Șterge</button></td>}
                    </tr>)}</tbody></table></div>}
        </section></div></>;
}

export default function ClientsPage() {
    const {company,isAdmin}=useCompany();
    return <Clients key={company.id} company={company} isAdmin={isAdmin}/>;
}
