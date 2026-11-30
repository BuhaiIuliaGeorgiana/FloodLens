const labels = {
    comparison:"Orbită și polarizări", band_comparison:"Acord VV/VH", band_results:"Rezultate pe benzi",
    filters:"Filtre aplicate", threshold:"Alegerea pragului", landcover_breakdown:"Rezultate după acoperirea terenului",
    settings:"Parametrii detecției", observation_id: "Observație", acquired_at: "Achiziție", status: "Stare", reason: "Detalii",
    scene_ids: "Scene de eveniment", baseline_scene_ids: "Scene de referință",
    valid_coverage_pct: "Acoperire validă (%)", valid_pixel_count: "Pixeli valizi",
    potential_flood_pixel_count: "Pixeli potențial inundați", warnings: "Avertismente",
    analyzable_area_pct: "Suprafață analizabilă (%)", sensor: "Senzor", id: "Scenă",
    date_utc: "Data UTC", cloud_cover_pct: "Nori pe întreaga scenă (%)", message: "Mesaj"
};

function Fields({ data }) {
    return <dl className="grid gap-1">{Object.entries(labels).map(([field, label]) => {
        const value = data[field];
        if (value == null || value === "" || (Array.isArray(value) && !value.length)) return null;
        return <div key={field} className="break-words"><dt className="font-semibold">{label}</dt>
            <dd>{Array.isArray(value) ? <ul>{value.map((text, i) => <li key={i}>{text}</li>)}</ul> :
                typeof value === "object" ? <details><summary>Vezi valori</summary><pre className="overflow-auto whitespace-pre-wrap">{JSON.stringify(value,null,2)}</pre></details> :
                typeof value === "number" ? value.toLocaleString("ro-RO", {maximumFractionDigits:2}) : value}</dd></div>;
    })}</dl>;
}

export default function SentinelDetails({ details }) {
    return <>{Object.entries(details ?? {}).map(([source, data]) =>
        <details key={source} className="rounded-lg border border-line p-3 text-sm">
            <summary>Detalii {source === "sentinel1" ? "Sentinel-1" : "Sentinel-2"}</summary>
            <Fields data={data}/>
            {data.observations?.map(obs => <article key={obs.observation_id} className="mt-3"><Fields data={obs}/></article>)}
            {Object.entries(data.scenes ?? {}).map(([period, scene]) =>
                <article key={period} className="mt-3"><strong>{period === "before" ? "Înainte de eveniment" : "În timpul evenimentului"}</strong><Fields data={scene}/></article>)}
        </details>)}</>;
}
