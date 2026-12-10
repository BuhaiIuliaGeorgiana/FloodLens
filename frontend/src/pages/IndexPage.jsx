import Comparison from "../components/PecheaComparison";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { listEvents } from "../services/eventService";
import rospin from "../assets/landing/rospin.png";
import radar from "../assets/pechea-radar.webp";
import "./landing.css";

function PublicEvents() {
    const [events, setEvents] = useState(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let active = true;
        listEvents().then(rows => {
            if (active) setEvents(rows.filter(row => row.visibility === "public" && row.slug && !row.company_id));
        }).catch(() => { if (active) setFailed(true); });
        return () => { active = false; };
    }, []);
    return <section id="evenimente" className="fl-catalog">
        <p className="fl-kicker">Arhiva publică</p><h2>Explorează evenimentele</h2>
        {events?.map(event => <Link className="fl-event" key={event.id} to={`/events/${encodeURIComponent(event.slug)}`}>
            <span>{event.title}</span><small>{event.started_at?.slice(0, 10)} · {event.locality || event.county}</small><b aria-hidden="true">↗</b>
        </Link>)}
        {!events?.length && <p role="status">{failed ? "Lista nu a putut fi încărcată." : events ? "Lista publică este momentan goală." : "Se încarcă evenimentele…"}</p>}
        <Link to="/demo">Deschide demonstrația Pechea ↗</Link>
    </section>;
}

export default function IndexPage() {
    return <div className="fl-public">
        <section className="fl-intro">
            <div className="fl-intro-copy">
                <p className="fl-kicker">Observarea Pământului / Inundații</p>
                <h1>Unde a ajuns apa?<br/><em>Ce verificăm întâi?</em></h1>
                <p>FloodLens folosește observații din satelit pentru a arăta unde s-a detectat apă și ce proprietăți sau drumuri merită verificate pe teren.</p>
                <div className="fl-actions"><Link className="btn" to="/demo">Deschide harta Pechea ↗</Link><a href="#comparatie">Compară imaginile ↓</a></div>
                <a className="fl-origin" href="https://www.rospin.org/masterclass">
                    <img src={rospin} alt="Romanian Space Initiative (ROSPIN)" width="182" height="56"/>
                    <span>Dezvoltat în cadrul<br/><strong>ROSPIN Masterclass</strong></span>
                </a>
            </div>
            <figure className="fl-radar"><div className="fl-orbit-art" aria-hidden="true">
                <i className="fl-orbit-ring"/><i className="fl-orbit-cross"/><i className="fl-satellite"><b/></i>
                </div><div className="fl-radar-image"><img src={radar} fetchPriority="high" alt="Textura radar a câmpurilor și a văii din zona Pechea"/>
                </div><div className="fl-scene-meta"><span>Pechea / Galați</span><small>Radar · VV</small></div>
                <figcaption><strong>Copernicus Sentinel-1</strong><time dateTime="2024-09-14T04:21Z">14.09.2024 · 04:21 UTC</time></figcaption>
            </figure>
        </section>
        <section className="fl-method" id="metoda">
            <div><p className="fl-kicker">De la orbită la parcelă</p><h2>O adresă singură nu arată cât teren a fost acoperit de apă.</h2>
                <p>Când sosesc mai multe avizări, un broker trebuie să decidă pe cine contactează întâi. O imagine datată oferă context inclusiv pentru parcelele greu accesibile.</p></div>
            <ol>
                <li><b>Observația</b><p>Sentinel-1 măsoară răspunsul radar inclusiv prin nori. Sentinel-2 oferă imagini optice și indici de apă acolo unde cerul permite observația.</p></li>
                <li><b>Detecția</b><p>Imaginile sunt aliniate, iar zonele utilizabile sunt delimitate. Analiza marchează separat apa potențială și suprafețele fără acoperire validă.</p></li>
                <li><b>Verificarea</b><p>Suprapunem detecțiile cu proprietăți și drumuri. Asigurătorul poate prioritiza vizitele, iar operatorul de infrastructură poate identifica segmente de verificat. Dauna se stabilește pe teren.</p></li>
            </ol>
        </section>
        <Comparison/>
        <section className="fl-brief" aria-labelledby="parcel-title">
            <div><p className="fl-kicker">Pentru asigurători</p><h2 id="parcel-title">Ce îi poți spune clientului după o inundație?</h2>
                <p>Pornești de la parcela clientului și data trecerii satelitului. În dosar poți păstra harta, observațiile din teren și fotografiile de la aceeași proprietate.</p></div>
            <dl>
                <dt>Unde s-a detectat apă?</dt><dd>Masca din ziua selectată reunește detecțiile valide din observațiile radar și optice disponibile. Verifică porțiunea care intersectează parcela.</dd>
                <dt>Cât din teren a putut fi analizat?</dt><dd>Citește împreună suprafața cu apă detectată și suprafața fără acoperire. Pentru o proprietate înregistrată doar ca punct, ai nevoie de contur ca să estimezi hectare.</dd>
                <dt>Ce mai trebuie verificat pe teren?</dt><dd>O trecere a satelitului poate rata o viitură scurtă. Notează ora observației în raport și cere fotografii dacă apa s-a retras înainte de achiziție.</dd>
            </dl>
        </section>
        <PublicEvents/>
        <section className="fl-brief" aria-labelledby="team-title">
            <div><p className="fl-kicker">ROSPIN · Cluj-Napoca</p><h2 id="team-title">Echipa FloodLens</h2>
                <p>Am dezvoltat FloodLens în cadrul Satellite Data Processing Masterclass, pornind de la o întrebare a brokerilor: după o inundație, pe cine contactăm întâi?</p></div>
            <ul className="fl-team">
                <li><strong>Buhai Iulia Georgiana</strong><span>Coordonare și analiză de date · UBB</span></li>
                <li><strong>Kónya Timea</strong><span>Backend · UBB</span></li>
                <li><strong>Luidort Zsuzsa</strong><span>Experiența utilizatorului · UTCN</span></li>
                <li><strong>Bartus Bíborka</strong><span>Backend și experiența utilizatorului · UTCN</span></li>
                <li><strong>Moréh Beáta</strong><span>Business și analiză de date · UBB</span></li>
            </ul>
        </section>
        <section className="fl-end"><div><p className="fl-kicker">Pentru echipa ta</p><h2>Verifică proprietățile din portofoliu.</h2></div>
            <div className="fl-actions"><Link className="btn" to="/signup">Creează cont</Link><Link to="/login">Autentificare</Link></div>
            <a href="https://github.com/BuhaiIuliaGeorgiana/FloodLens/issues">Contact tehnic cu echipa · GitHub ↗</a>
        </section>
    </div>;
}
