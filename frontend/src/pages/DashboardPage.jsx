import { useState, useEffect } from "react";
import { Link } from "react-router";

import { useCompany } from "../hooks/useCompany";
import { listEvents } from "../services/eventService";
import Icon from "../components/Icon";

import EventList from "../components/EventList";

function Tile({to,icon,title,text}) {
    return <Link to={to} className="work-action">
        <span className="icon-chip"><Icon name={icon} size={19}/></span>
        <span><strong>{title}</strong><small>{text}</small></span><Icon name="arrowRight" size={16}/>
    </Link>;
}

function Stat({value,label,icon}) {
    return <div className="work-stat"><span className="work-stat-icon"><Icon name={icon} size={19}/></span>
        <div><span>{label}</span><strong>{value}</strong></div></div>;
}

function DashboardPage(){
    const {company,membership,isAdmin} = useCompany();
    const [events,setEvents] = useState([]);
    const [eventsLoading,setEventsLoading] = useState(true);
    const [eventsError,setEventsError] = useState("");

    useEffect(() => {
        let ignore = false;

        async function loadEvents(){
            try{
                const data = await listEvents();

                if(!ignore){
                    setEvents(data);
                }
            }catch(err){
                if(!ignore){
                    setEventsError(err.message);
                }
            }finally{
                if(!ignore){
                    setEventsLoading(false);
                }
            }
        }

        loadEvents();

        return () => {
            ignore = true;
        };
    }, []);

    const companyReady = company && membership.profile_complete;
    const ongoing = events.filter((event) => !event.ended_at).length;
    const companyEvents = company ? events.filter((event) => event.company_id === company.id).length : 0;

    return(
        <>
            <header className="work-hero"><div>
                <div className="eyebrow">Dashboard</div><h1>{company?.name ?? "Spațiul tău de lucru"}</h1>
                <p>{company ? "Monitorizarea evenimentelor și a proprietăților din portofoliu." : "Evenimente personale și analize de inundație."}</p>
                <Link to="/events/new" className="btn"><Icon name="plus" size={17}/>Eveniment nou</Link>
            </div><small>Copernicus Sentinel-1 · Pechea, septembrie 2024</small></header>
            <div className="work-stats">
                <Stat icon="layers" value={eventsLoading || eventsError ? "–" : events.length} label="Evenimente vizibile"/>
                <Stat icon="water" value={eventsLoading || eventsError ? "–" : ongoing} label="În desfășurare"/>
                {company && <Stat icon="building" value={eventsLoading || eventsError ? "–" : companyEvents} label="Evenimente ale firmei"/>}
            </div>
            <div className="work-columns">
            <section className="card" aria-labelledby="events-title">
                <div className="card-header"><h2 id="events-title" className="card-title">Evenimente de inundație</h2></div>

                {eventsLoading && <p className="loading">Se încarcă evenimentele…</p>}
                {eventsError && <p role="alert">{eventsError}</p>}

                {!eventsLoading && !eventsError && (
                    <EventList events={events} empty={<><strong className="block text-deep-teal">Niciun eveniment încă</strong>
                        <Link to="/events/new">Creează primul eveniment</Link> sau explorează <Link to="/demo">demo-ul</Link>.</>}/>
                )}
            </section>
            <section className="card" aria-labelledby="actions-title">
                <div className="card-header"><h2 id="actions-title" className="card-title">Acțiuni rapide</h2>
                    {company && <span className="badge">{isAdmin ? "Administrator" : "Angajat"}</span>}</div>
                <div className="work-actions">

                    <Tile to="/profile" icon="user" title="Profil" text="Datele tale profesionale." sand/>
                    {companyReady && isAdmin && <>
                        <Tile to="/company/employees" icon="users" title="Gestionare angajați" text="Invitații, profiluri și membri."/>
                        <Tile to="/company/clients" icon="briefcase" title="Gestionare clienți" text="Adaugă și editează clienții firmei." sand/>
                        <Tile to="/company/edit" icon="edit" title="Editare date firmă" text="CUI, adresă, contact."/>
                        <Tile to="/company/events" icon="map" title="Evenimentele firmei" text="Toate evenimentele echipei." sand/>
                    </>}
                    {companyReady && !isAdmin && <>
                        <Tile to="/company" icon="building" title="Date firmă" text="Informațiile oficiale ale firmei."/>
                        <Tile to="/company/clients" icon="briefcase" title="Clienți" text="Lista clienților firmei." sand/>
                        <Tile to="/company/events" icon="map" title="Evenimente firmă" text="Evenimentele create de echipă."/>
                    </>}
                    {!company && <Tile to="/company/setup" icon="building" title="Creează o firmă" text="Sau intră cu un cod de invitație."/>}
                </div>
            </section>


            </div>
        </>
    );
}

export default DashboardPage;
