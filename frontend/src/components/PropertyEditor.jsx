import AoiDrawMap from "./AoiDrawMap";
import { area } from "@turf/area";
import { ha } from "../utils/propertyExposure.mjs";
import StreetSuggestions from "./StreetSuggestions";
import { locatePlace } from "../services/geocodeService";
import { normalize } from "../utils/places";
import countyBounds from "../data/countyBounds.json";
import { useEffect, useId, useState } from "react";
import { MapContainer, TileLayer, CircleMarker, useMap, useMapEvents } from "react-leaflet";
import { addressOf, saveProperty, removeProperty, setPropertyArchived } from "../services/propertyService";

const fields = [
    ["name", "Denumire", 200, true], ["country", "Țară", 100, true], ["county", "Județ", 100],
    ["locality", "Localitate", 150, true], ["street", "Stradă", 200],
    ["street_number", "Număr", 30], ["address_details", "Detalii adresă", 500],
    ["cadastral_id", "ID cadastral", 100],
];
const types = { house: "Casă", apartment: "Apartament", commercial: "Spațiu comercial", land: "Teren", other: "Altele" };

function ChoosePoint({ onChange }) {
    useMapEvents({ click: ({ latlng }) => onChange(latlng) });
    return null;
}

function AddressFocus({ target, onError }) {
    const map = useMap();
    useEffect(() => {
        if (!target) return;
        const controller = new AbortController();
        const bounds = countyBounds[target.county];
        if (bounds) map.fitBounds(bounds, { padding: [12, 12] });
        if (target.locality) {
            locatePlace(target.county, target.locality, controller.signal).then(result => {
                if (controller.signal.aborted) return;
                if (result) map.fitBounds(result, { maxZoom: 15, padding: [12, 12] });
                else onError("Localitatea nu a putut fi poziționată. Poți alege manual punctul pe hartă.");
            }).catch(() => {
                if (!controller.signal.aborted) onError("Localizarea automată este indisponibilă. Poți alege manual punctul.");
            });
        }
        return () => controller.abort();
    }, [target, map, onError]);
    return null;
}

export default function PropertyEditor({ companyId, client, rows, companyProperties = rows, isAdmin, reload }) {
    const [editing, setEditing] = useState(null);
    const [showArchived, setShowArchived] = useState(false);
    const [parcelMode, setParcelMode] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [target, setTarget] = useState(null);
    const [places, setPlaces] = useState(null);
    const streetList = useId();
    const romanian = normalize(editing?.country ?? "") === "romania";
    useEffect(() => {
        if (romanian) import("../data/romania.json").then(data => setPlaces(data.default)).catch(() => setPlaces(null));
    }, [romanian]);
    function openEditor(row) {
        setTarget(null);
        setError("");
        setParcelMode(Boolean(row.boundary_geojson));
        setEditing(row);
    }
    function choosePlace(key, value) {
        const next = { ...editing, [key]: value, street: "", street_number: "", latitude: "", longitude: "" };
        if (key === "county") next.locality = "";
        setEditing(next);
        setError("");
        setTarget({ county: next.county, locality: next.locality });
    }
    const streets = [...new Set(companyProperties.filter(row =>
        normalize(row.country ?? "") === normalize(editing?.country ?? "") &&
        normalize(row.county ?? "") === normalize(editing?.county ?? "") &&
        normalize(row.locality ?? "") === normalize(editing?.locality ?? "")
    ).map(row => row.street).filter(Boolean))].sort((a,b) => a.localeCompare(b,"ro"));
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
            window.dispatchEvent(new CustomEvent("floodlens:portfolio-updated", {detail:{companyId}}));
        } catch (err) {
            setError(err.code === "23503" ? "Proprietatea are dosare asociate. Arhivează proprietatea pentru a păstra dosarele." : err.message);
        } finally {
            setBusy(false);
        }
    }

    function submit(event) {
        event.preventDefault();
        const latitude = editing.latitude === "" || editing.latitude == null ? null : Number(editing.latitude);
        const longitude = editing.longitude === "" || editing.longitude == null ? null : Number(editing.longitude);
        const boundary = parcelMode ? editing.boundary_geojson : null;
        if (parcelMode && (!boundary || !(area(boundary) > 0))) {
            setError("Desenează și închide un contur cu suprafață pozitivă.");
            return;
        }
        if (!parcelMode && (latitude === null) !== (longitude === null)) {
            setError("Completează ambele coordonate sau lasă ambele câmpuri goale.");
            return;
        }
        const values = Object.fromEntries(fields.map(([key]) => [key, editing[key]?.trim() || null]));
        values.area_ha = editing.area_ha === "" || editing.area_ha == null ? null : Number(editing.area_ha);
        if (values.area_ha !== null && (!Number.isFinite(values.area_ha) || values.area_ha < 0 || values.area_ha > 1_000_000_000)) {
            setError("Suprafața trebuie să fie un număr între 0 și 1.000.000.000 ha.");
            return;
        }
        action(async () => {
            await saveProperty(companyId, client.id, editing.id, { ...values, property_type: editing.property_type, boundary_geojson: boundary, latitude: boundary?.coordinates[0][0][1] ?? latitude, longitude: boundary?.coordinates[0][0][0] ?? longitude });
            setEditing(null);
        });
    }

    const shownRows = rows.filter(row => Boolean(row.archived_at) === showArchived);
    return <section className="card grid gap-4">
        <h2>Proprietăți · {client.name}</h2>
        {client.archived_at && <p>Client arhivat. Restaurează clientul pentru a modifica proprietățile.</p>}
        {(isAdmin || client.archived_at) && <button type="button" className="btn btn-secondary btn-sm justify-self-start" disabled={busy} onClick={()=>{setShowArchived(v=>!v);setEditing(null);setError("");}}>{showArchived ? "Proprietăți active" : "Vezi proprietățile arhivate"}</button>}
        {error && <p role="alert">{error}</p>}
        {!shownRows.length && <p>{showArchived ? "Nu există proprietăți arhivate." : "Nu există proprietăți active înregistrate."}</p>}
        <ul className="grid gap-3">{shownRows.map(row => <li key={row.id}>
            <strong>{row.name}</strong> · {types[row.property_type]} · {addressOf(row)}
            <p>{row.boundary_geojson && `Contur · ${ha(area(row.boundary_geojson) / 10000)} · `}{row.latitude == null ? "Fără coordonate" : `${row.latitude}, ${row.longitude} · ${row.location_verified ? "Poziție confirmată" : "Localizare de verificat"}`}</p>
            {isAdmin && <div className="flex flex-wrap gap-2">
                {!row.archived_at && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => openEditor(row)}>Editează</button>}
                {!row.archived_at && !row.location_verified && row.latitude != null && <button className="btn btn-secondary btn-sm" disabled={busy}
                    onClick={() => {
                        if (window.confirm(`Confirmi ${row.boundary_geojson ? "conturul desenat" : `poziția ${row.latitude}, ${row.longitude}`} pentru ${row.name}?`))
                            action(() => saveProperty(companyId, client.id, row.id, { location_verified: true }));
                    }}>Confirmă poziția</button>}
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => {
                    const archived = !row.archived_at;
                    if (window.confirm(archived ? `Arhivezi proprietatea ${row.name}? Dosarele existente rămân accesibile.` : `Restaurezi proprietatea ${row.name}?`)) action(async () => {
                        await setPropertyArchived(companyId, row.id, archived);
                        setEditing(null);
                    });
                }}>{row.archived_at ? "Restaurează" : "Arhivează"}</button>
                <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => {
                    if (window.confirm(`Ștergi definitiv proprietatea ${row.name}?`)) action(async () => {
                        await removeProperty(companyId, row.id);
                        setEditing(null);
                    });
                }}>Șterge</button>
            </div>}
        </li>)}</ul>
        {isAdmin && !showArchived && !editing && <button className="btn" disabled={busy} onClick={() => openEditor({ country: "România", property_type: "other" })}>Proprietate nouă</button>}
        {isAdmin && editing && <form onSubmit={submit} className="grid gap-3">
            <fieldset disabled={busy} className="fieldset">
                {fields.map(([key, label, length, required]) => <label className="field" key={key}>{label}
                    {romanian && places && ["county", "locality"].includes(key) ?
                        <select required disabled={key === "locality" && !editing.county && !editing.locality} value={editing[key] ?? ""}
                            onChange={e => choosePlace(key, e.target.value)}>
                            <option value="">Alege {key === "county" ? "județul" : "localitatea"}</option>
                            {[...new Set([editing[key], ...(key === "county" ? Object.keys(places) : places[editing.county] ?? [])].filter(Boolean))].map(name =>
                                <option key={name}>{name}</option>)}
                        </select> :
                    <input list={key === "street" ? streetList : undefined} required={required} maxLength={length} value={editing[key] ?? ""}
                        onChange={e => setEditing({ ...editing, [key]: e.target.value })}/>}</label>)}
                <StreetSuggestions key={[editing.country,editing.county,editing.locality].join("|")} id={streetList}
                    county={editing.county} locality={editing.locality} known={streets} lookup={romanian}/>
                <label className="field">Tip<select value={editing.property_type} onChange={e => setEditing({ ...editing, property_type: e.target.value })}>
                    {Object.entries(types).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select></label>
                <label className="field">Suprafață (ha)<input type="number" min="0" step="any" value={editing.area_ha ?? ""}
                    onChange={e => setEditing({ ...editing, area_ha: e.target.value })}/></label>
                {!parcelMode && [["latitude", "Latitudine", 90], ["longitude", "Longitudine", 180]].map(([key, label, max]) =>
                    <label className="field" key={key}>{label}<input type="number" step="any" min={-max} max={max}
                        value={editing[key] ?? ""} onChange={e => setEditing({ ...editing, [key]: e.target.value })}/></label>)}
            </fieldset>
            <label className="field">Reprezentarea proprietății<select disabled={busy} value={parcelMode ? "parcel" : "point"} onChange={e => setParcelMode(e.target.value === "parcel")}>
                <option value="point">Punct la adresă</option><option value="parcel">Conturul terenului</option></select></label>
            {parcelMode ? <><p>Alege poligonul sau dreptunghiul din hartă. Închide conturul apăsând primul vârf. După salvare, confirmă conturul pentru analiză.</p>
                <AoiDrawMap initial={editing.boundary_geojson} center={coordinates ?? undefined} zoom={coordinates ? 14 : 7}
                    focus={target ? countyBounds[target.county] : undefined}
                    onChange={boundary => setEditing(previous => ({...previous, boundary_geojson: boundary}))}/>
                {editing.boundary_geojson && <p>Suprafață desenată · {ha(area(editing.boundary_geojson)/10000)}</p>}</> : <><p>Alege punctul pe hartă sau introdu coordonatele.</p>
            <MapContainer key={editing.id ?? "new"} center={coordinates ?? [45.94, 25]} zoom={coordinates ? 15 : 6} style={{ height: 280 }}>
                <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" attribution="&copy; OpenStreetMap contributors"/>
                <AddressFocus target={target} onError={setError}/>
                <ChoosePoint onChange={point => { if (!busy) setEditing({ ...editing, latitude: point.lat.toFixed(7), longitude: point.lng.toFixed(7) }); }}/>
                {coordinates && <CircleMarker center={coordinates} radius={7}/>}
            </MapContainer></>}
            <div className="flex gap-2"><button disabled={busy} className="btn">Salvează</button>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setEditing(null)}>Anulează</button></div>
        </form>}
    </section>;
}
