import { useState } from "react";
import { Link } from "react-router";
import before from "../assets/landing/before.webp";
import during from "../assets/landing/during.webp";
import after from "../assets/landing/after.webp";
import "../pages/landing.css";

const observations = [
    { label: "În timpul evenimentului", date: "18 septembrie", time: "09:07:42", image: during },
    { label: "După eveniment", date: "23 septembrie", time: "09:07:48", image: after },
];

export default function PecheaComparison() {
    const [period, setPeriod] = useState(0);
    const [split, setSplit] = useState(50);
    const observation = observations[period];
    return <section id="comparatie" className="fl-compare">
        <div className="fl-notes">
            <p className="fl-kicker">Studiu de caz / Pechea, Galați</p>
            <h2>Cum s-a schimbat suprafața apei?</h2>
            <p>Compară aceeași zonă înainte, în timpul și după inundație. Satelitul Sentinel-2 a înregistrat fiecare dintre aceste imagini la o altă trecere.</p>
            <fieldset><legend>Compară 24 august cu</legend>
                {observations.map((item, index) => <label key={item.date}>
                    <input type="radio" name="fl-period" checked={period === index} onChange={() => setPeriod(index)}/>
                    <span><strong>{item.date} 2024</strong><small>{item.label} · {item.time} UTC</small></span>
                </label>)}
            </fieldset>
            <p className="fl-fine">Indicele de apă MNDWI folosește benzile verde și infraroșu. Valorile mai mari sugerează prezența apei. Norii și umbrele pot afecta interpretarea.</p>
            <Link to="/demo">Explorează straturile pe hartă ↗</Link>
        </div>
        <figure>
            <div className="fl-swipe" style={{"--split": split + "%"}}>
                <img loading="lazy" src={observation.image} alt={`Indicele de apă din ${observation.date} 2024`}/>
                <img loading="lazy" className="fl-left" src={before} alt="Indicele de apă din 24 august 2024"/>
                <i className="fl-divider" aria-hidden="true"><b>↔</b></i>
                <span className="fl-tag">24 AUG</span><span className="fl-tag fl-right">{period === 0 ? "18 SEPT" : "23 SEPT"}</span>
                <input aria-label="Poziția liniei de comparație" aria-valuetext={`${split}% din imaginea din august`} type="range" min="0" max="100" value={split} onChange={e => setSplit(Number(e.target.value))}/>
            </div>
            <figcaption><span>Deplasează linia sau folosește săgețile tastaturii.</span><span className="fl-scale">−0,5 <i/> +0,5 MNDWI</span></figcaption>
        </figure>
    </section>;
}

