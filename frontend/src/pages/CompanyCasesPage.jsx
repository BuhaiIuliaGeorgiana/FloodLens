import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useCompany } from "../hooks/useCompany";
import { companyCases } from "../services/caseFileService";

const normalize = text => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("ro");

function Register({ company }) {
    const [files, setFiles] = useState(null);
    const [error, setError] = useState("");
    const [query, setQuery] = useState("");
    const [limit, setLimit] = useState(5);
    useEffect(() => {
        let active = true;
        companyCases(company.id).then(rows => { if (active) setFiles(rows); })
            .catch(e => { if (active) setError(e.message); });
        return () => { active = false; };
    }, [company.id]);
    const results = files?.filter(file => {
        const property = file.client_properties;
        return normalize([file.id, file.flood_events.title, property?.name, property?.locality,
            property?.company_clients?.name].filter(Boolean).join(" ")).includes(normalize(query.trim()));
    });
    return <section className="card grid gap-4">
        <h1>Dosarele firmei</h1>
        <label className="field">Caută după client, proprietate, eveniment sau număr de dosar
            <input type="search" value={query} onChange={e => {setQuery(e.target.value); setLimit(5);}}/>
        </label>
        {error ? <p role="alert">{error}</p> : !results ? <p role="status">Se încarcă dosarele…</p> :
            !results.length ? <p>{query ? "Niciun dosar pentru această căutare." : "Firma nu are dosare deschise."}</p> :
            <ul>{results.slice(0,limit).map(file => <li key={file.id} className="border-b border-line py-3">
                <Link to={'/events/' + encodeURIComponent(file.flood_events.slug) + '?dosar=' + file.id + '#dosare'}>
                    <strong>{file.client_properties?.company_clients?.name} · {file.client_properties?.name}</strong>
                    <br/>{file.flood_events.title} · {file.id.slice(0,8).toUpperCase()}
                </Link></li>)}</ul>}
        {results?.length > limit && <button className="btn justify-self-start" onClick={()=>setLimit(limit+5)}>Mai multe dosare ({limit}/{results.length})</button>}
    </section>;
}
export default function CompanyCasesPage() {
    const {company} = useCompany();
    return <Register key={company.id} company={company}/>;
}
