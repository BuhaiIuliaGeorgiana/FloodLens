import { useEffect, useRef, useState } from "react";
import { locatePlace } from "../services/geocodeService";
import { splitLocality } from "../utils/places";

export default function StreetSuggestions({ id, county, locality, known, lookup }) {
    const [names,setNames]=useState([]);
    const [message,setMessage]=useState("");
    const [busy,setBusy]=useState(false);
    const pending=useRef(null);
    useEffect(() => () => pending.current?.abort(), []);
    async function search() {
        if (pending.current) return;
        const controller=new AbortController();
        pending.current=controller;
        const timer=setTimeout(()=>controller.abort(),23000);
        setBusy(true);
        try {
            const box=await locatePlace(county,locality,controller.signal);
            if (!box || !box.flat().every(Number.isFinite)) throw new Error();
            const [[south,west],[north,east]]=box;
            const name=JSON.stringify(splitLocality(locality).name);
            const query='[out:json][timeout:12];nwr["addr:street"]["addr:city"='+name+']('+[south,west,north,east].join(",")+');out tags 500;';
            const response=await fetch("https://overpass-api.de/api/interpreter",{method:"POST",
                body:new URLSearchParams({data:query}),signal:controller.signal});
            if (!response.ok) throw new Error();
            const json=await response.json();
            const streets=[...new Set((json.elements ?? []).map(item=>item.tags?.["addr:street"]).filter(Boolean))];
            setNames(streets);
            setMessage(streets.length ? "Sugestii din adrese OpenStreetMap. Poți scrie și altă stradă." : "Nu au fost găsite sugestii. Poți scrie strada manual.");
        } catch {setMessage("Căutarea nu este disponibilă. Poți scrie strada manual.");}
        finally {clearTimeout(timer);pending.current=null;setBusy(false);}
    }
    return <><datalist id={id}>{[...new Set([...known,...names])].sort((a,b)=>a.localeCompare(b,"ro")).map(s=><option key={s} value={s}/>)}</datalist>
        {lookup && county && locality && <div>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={search}>
                {busy ? "Se caută străzi…" : "Caută sugestii de străzi în OpenStreetMap"}</button>
            {message && <p role="status">{message}</p>}
        </div>}</>;
}
