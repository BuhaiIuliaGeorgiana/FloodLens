import { useState } from "react";
import { MapContainer, TileLayer, CircleMarker, useMapEvents } from "react-leaflet";
import { addressOf, saveProperty, removeProperty } from "../services/propertyService";

const fields = [
    ["name", "Denumire", 200, true], ["country", "Țară", 100, true], ["county", "Județ", 100],
    ["locality", "Localitate", 150, true], ["street", "Stradă", 200],
    ["street_number", "Număr", 30], ["address_details", "Detalii adresă", 500],
];
const types = { house: "Casă", apartment: "Apartament", commercial: "Spațiu comercial", land: "Teren", other: "Altele" };

function ChoosePoint({ onChange }) {
    useMapEvents({ click: ({ latlng }) => onChange(latlng) });
    return null;
}

export default function PropertyEditor({ companyId, client, rows, isAdmin, reload }) {
    const [editing, setEditing] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const coordinates = editing?.latitude !== "" && editing?.longitude !== ""
        && editing?.latitude != null && editing?.longitude != null
        && Math.abs(Number(editing.latitude)) <= 90 && Math.abs(Number(editing.longitude)) <= 180
        ? [Number(editing.latitude), Number(editing.longitude)] : null;

    async function action(fn) {
        setBusy(true);
        setError("");
        try {
            await fn();
            await reload();
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    }

    function submit(event) {
        event.preventDefault();
        const latitude = editing.latitude === "" || editing.latitude == null ? null : Number(editing.latitude);
        const longitude = editing.longitude === "" || editing.longitude == null ? null : Number(editing.longitude);
        if ((latitude === null) !== (longitude === null)) {
            setError("Completează ambele coordonate sau lasă ambele câmpuri goale.");
            return;
        }
        const values = Object.fromEntries(fields.map(([key]) => [key, editing[key]?.trim() || null]));
        action(async () => {
            await saveProperty(companyId, client.id, editing.id, { ...values, property_type: editing.property_type, latitude, longitude });
            setEditing(null);
        });
    }

    return <section className="card grid gap-4">
        <h2>Proprietăți · {client.name}</h2>
        {error && <p role="alert">{error}</p>}
        {!rows.length && <p>Nu există proprietăți înregistrate.</p>}
        <ul className="grid gap-3">{rows.map(row => <li key={row.id}>
            <strong>{row.name}</strong> · {types[row.property_type]} · {addressOf(row)}
            <p>{row.latitude == null ? "Fără coordonate" : `${row.latitude}, ${row.longitude} · ${row.location_verified ? "Poziție confirmată" : "Localizare de verificat"}`}</p>
            {isAdmin && <div className="flex flex-wrap gap-2">
                <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setEditing(row)}>Editează</button>
                {!row.location_verified && row.latitude != null && <button className="btn btn-secondary btn-sm" disabled={busy}
                    onClick={() => {
                        if (window.confirm(`Confirmi poziția ${row.latitude}, ${row.longitude} pentru ${row.name}?`))
                            action(() => saveProperty(companyId, client.id, row.id, { location_verified: true }));
                    }}>Confirmă poziția</button>}
                <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => {
                    if (window.confirm(`Ștergi proprietatea ${row.name}?`)) action(async () => {
                        await removeProperty(companyId, row.id);
                        setEditing(null);
                    });
                }}>Șterge</button>
            </div>}
        </li>)}</ul>
        {isAdmin && !editing && <button className="btn" disabled={busy} onClick={() => setEditing({ country: "România", property_type: "other" })}>Proprietate nouă</button>}
        {isAdmin && editing && <form onSubmit={submit} className="grid gap-3">
            <fieldset disabled={busy} className="fieldset">
                {fields.map(([key, label, length, required]) => <label className="field" key={key}>{label}
                    <input required={required} maxLength={length} value={editing[key] ?? ""}
                        onChange={e => setEditing({ ...editing, [key]: e.target.value })}/></label>)}
                <label className="field">Tip<select value={editing.property_type} onChange={e => setEditing({ ...editing, property_type: e.target.value })}>
                    {Object.entries(types).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select></label>
                {[["latitude", "Latitudine", 90], ["longitude", "Longitudine", 180]].map(([key, label, max]) =>
                    <label className="field" key={key}>{label}<input type="number" step="any" min={-max} max={max}
                        value={editing[key] ?? ""} onChange={e => setEditing({ ...editing, [key]: e.target.value })}/></label>)}
            </fieldset>
            <p>Alege punctul pe hartă sau introdu coordonatele.</p>
            <MapContainer key={editing.id ?? "new"} center={coordinates ?? [45.94, 25]} zoom={coordinates ? 15 : 6} style={{ height: 280 }}>
                <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" attribution="&copy; OpenStreetMap contributors"/>
                <ChoosePoint onChange={point => { if (!busy) setEditing({ ...editing, latitude: point.lat.toFixed(7), longitude: point.lng.toFixed(7) }); }}/>
                {coordinates && <CircleMarker center={coordinates} radius={7}/>}
            </MapContainer>
            <div className="flex gap-2"><button disabled={busy} className="btn">Salvează</button>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setEditing(null)}>Anulează</button></div>
        </form>}
    </section>;
}
