import { useMemo, useState } from "react";
import { addClients } from "../services/companyService";
import { addProperties, saveProperty } from "../services/propertyService";
import { createPortfolioPreview, downloadPortfolioTemplate, parsePortfolioFile, PORTFOLIO_FIELDS, suggestColumnMapping } from "../utils/portfolioImport.mjs";
import PortfolioExportMenu from "./PortfolioExportMenu";
import PropertyValidationTable from "./PropertyValidationTable";

export default function ImportExportModal({ companyId, clients, properties, onClose, onImported }) {
    const [fileData, setFileData] = useState(null);
    const [mapping, setMapping] = useState({});
    const [edits, setEdits] = useState({});
    const [error, setError] = useState("");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const [skipErrors, setSkipErrors] = useState(true);

    const rows = useMemo(() => fileData
        ? createPortfolioPreview(fileData.rows, mapping, edits, clients, properties) : [], [fileData, mapping, edits, clients, properties]);
    const conflicts = rows.filter(row => row.duplicate || row.duplicateInFile !== null).length;
    const missing = rows.filter(row => row.errors.length).length;
    const valid = rows.filter(row => !row.errors.length && !row.duplicate && row.duplicateInFile === null).length;
    const importable = rows.filter(row => !row.errors.length && row.duplicateAction !== "skip").length;

    async function loadFile(file) {
        setError("");
        setMessage("");
        setEdits({});
        try {
            const data = await parsePortfolioFile(file);
            setFileData(data);
            setMapping(suggestColumnMapping(data.headers));
        } catch (err) {
            setFileData(null);
            setError(err.message);
        }
    }

    function editRow(index, key, value) {
        setEdits(previous => ({ ...previous, [index]: { ...previous[index], [key]: value } }));
    }

    async function importRecords() {
        setBusy(true);
        setError("");
        setMessage("");
        let completed = 0;
        let changed = false;
        try {
            const importedClients = new Map();
            const pendingClients = new Map();
            const clientKeyOf = record => `${record.email.toLowerCase()}|${record.client_name.toLowerCase()}`;
            for (const row of rows.filter(row => !row.errors.length && row.duplicateAction !== "skip")) {
                if (row.duplicateAction === "update" && row.duplicate && row.matchedClient?.id !== row.duplicate.client_id)
                    throw new Error("Proprietatea apartine altui client. Verifica asocierea.");
                const clientKey = clientKeyOf(row.record);
                if (row.matchedClient) {
                    importedClients.set(clientKey, row.matchedClient);
                    pendingClients.delete(clientKey);
                }
                else if (!importedClients.has(clientKey) && !pendingClients.has(clientKey))
                    pendingClients.set(clientKey, { name: row.record.client_name, email: row.record.email || null, phone: row.record.phone || null });
            }
            const clientsToAdd = [...pendingClients.entries()];
            for (let offset = 0; offset < clientsToAdd.length; offset += 500) {
                const batch = clientsToAdd.slice(offset, offset + 500);
                const inserted = await addClients(companyId, batch.map(([, client]) => client));
                inserted.forEach(client => importedClients.set(
                    `${client.email?.toLowerCase() ?? ""}|${client.name.toLowerCase()}`, client));
                changed = changed || inserted.length > 0;
                if (inserted.length !== batch.length) throw new Error("Un lot de clienți nu a fost salvat complet.");
            }

            const operations = [];
            const operationByRow = new Map();
            for (const row of rows) {
                if (row.errors.length || row.duplicateAction === "skip") continue;
                const client = row.matchedClient ?? importedClients.get(clientKeyOf(row.record));
                if (!client) throw new Error(`Clientul de la rândul ${row.index + 2} nu a putut fi asociat.`);
                const values = {
                    name: row.record.property_name || row.record.property_address.slice(0, 200),
                    property_type: "land",
                    country: "Romania",
                    county: null,
                    locality: null,
                    street: null,
                    street_number: null,
                    address_details: row.record.property_address,
                    cadastral_id: row.record.cadastral_id || null,
                    area_ha: row.record.area_ha,
                    boundary_geojson: null,
                    longitude: null,
                    latitude: null,
                    location_verified: false,
                };
                const target = row.duplicate;
                if (!target && row.duplicateInFile !== null) {
                    const earlierOperation = operationByRow.get(row.duplicateInFile);
                    if (row.duplicateAction === "update" && earlierOperation) {
                        if (earlierOperation.clientId !== client.id)
                            throw new Error("Randurile duplicate au clienti diferiti. Verifica asocierea.");
                        earlierOperation.values = values;
                        earlierOperation.propertyName = row.record.property_name;
                        operationByRow.set(row.index, earlierOperation);
                        continue;
                    }
                }
                const operation = row.duplicateAction === "update" && target
                    ? { kind: "update", target, clientId: client.id, values }
                    : { kind: "insert", clientId: client.id, values };
                if (row.duplicateAction === "update" && !target)
                    throw new Error("Randul initial a fost omis. Alege explicit o alta actiune.");
                operation.propertyName = row.record.property_name;
                operations.push(operation);
                operationByRow.set(row.index, operation);
            }

            const inserts = operations.filter(operation => operation.kind === "insert");
            for (let offset = 0; offset < inserts.length; offset += 500) {
                const batch = inserts.slice(offset, offset + 500);
                const saved = await addProperties(companyId, batch.map(operation => ({
                    ...operation.values, client_id: operation.clientId,
                })));
                completed += saved.length;
                changed = changed || saved.length > 0;
                if (saved.length !== batch.length) throw new Error("Un lot de proprietăți nu a fost salvat complet.");
            }
            for (const operation of operations.filter(operation => operation.kind === "update")) {
                if (!operation.propertyName && !operation.values.cadastral_id && operation.values.area_ha == null) continue;
                await saveProperty(companyId, operation.target.client_id, operation.target.id, {
                    ...(operation.values.cadastral_id ? { cadastral_id: operation.values.cadastral_id } : {}),
                    ...(operation.values.area_ha != null ? { area_ha: operation.values.area_ha } : {}),
                    ...(operation.propertyName ? { name: operation.propertyName } : {}),
                });
                completed++;
                changed = true;
            }
            window.dispatchEvent(new CustomEvent("floodlens:portfolio-updated", { detail: { companyId } }));
            await onImported();
            setMessage(`${completed} proprietăți importate sau actualizate.`);
            if (missing && !skipErrors) setMessage(`${completed} proprietăți importate; rândurile cu erori au fost omise.`);
        } catch (err) {
            const prefix = completed ? `${completed} proprietăți au fost salvate înainte de eroare. `
                : changed ? "Unii clienți au fost salvați înainte de eroare. " : "";
            setError(`${prefix}${err.message}`);
            if (changed) {
                window.dispatchEvent(new CustomEvent("floodlens:portfolio-updated", { detail: { companyId } }));
                try {
                    await onImported();
                } catch (refreshError) {
                    setError(previous => `${previous} Reîmprospătarea listei a eșuat: ${refreshError.message}`);
                }
            }
        } finally {
            setBusy(false);
        }
    }

    const unresolved = !skipErrors && missing > 0;

    return <div className="fixed inset-0 z-[1100] overflow-y-auto bg-deep-teal/55 p-3 sm:p-8 lg:left-[212px]" role="presentation" onMouseDown={event => {
        if (event.target === event.currentTarget && !busy) onClose();
    }}>
        <section role="dialog" aria-modal="true" aria-labelledby="portfolio-modal-title"
            className="mx-auto my-2 grid w-full min-w-0 max-w-7xl gap-5 overflow-x-hidden overflow-y-auto rounded-xl bg-white p-4 shadow-xl sm:my-0 sm:max-h-[calc(100dvh-4rem)] sm:p-7">
            <header className="flex flex-wrap items-start justify-between gap-3">
                <div><p className="eyebrow">Portofoliu firmă</p><h2 id="portfolio-modal-title" className="text-2xl">Import și export</h2></div>
                <button className="btn btn-secondary btn-sm" disabled={busy} onClick={onClose}>Închide</button>
            </header>
            <div className="grid min-w-0 gap-5 xl:grid-cols-2">
                <section className="grid min-w-0 content-start gap-3">
                    <h3 className="font-semibold">Importă clienți și proprietăți</h3>
                    <p className="text-sm text-muted">Câmpuri obligatorii: client_name și property_address. Adresele importate rămân neconfirmate până la verificarea poziției pe hartă.</p>
                    <button className="btn btn-secondary justify-self-start" onClick={()=>downloadPortfolioTemplate().catch(err=>setError(err.message))}>Descarcă Excel Template (.xlsx)</button>
                    <label className="grid min-h-32 cursor-pointer place-items-center rounded-lg border-2 border-dashed border-line bg-subtle p-5 text-center"
                        onDragOver={event => event.preventDefault()} onDrop={event => {
                            event.preventDefault();
                            const file = event.dataTransfer.files?.[0];
                            if (file) loadFile(file);
                        }}>
                        <span><strong>Trage fișierul aici</strong> sau selectează .xlsx, .xls ori .csv</span>
                        <input className="sr-only" type="file" accept=".xlsx,.xls,.csv" disabled={busy} onChange={event => {
                            const file = event.target.files?.[0];
                            if (file) loadFile(file);
                            event.target.value = "";
                        }}/>
                    </label>
                    {fileData && <div className="grid gap-3">
                        <p className="text-sm">{fileData.rows.length} rânduri · mapare coloane</p>
                        {!fileData.hasHeaders && <p className="notice">Fișier fără antet detectat. Coloanele au fost asociate în ordinea modelului; verifică maparea înainte de import.</p>}
                        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(180px,100%),1fr))] gap-3">
                            {PORTFOLIO_FIELDS.map(field => <label className="field" key={field.key}>{field.label}
                                <select value={mapping[field.key] ?? ""} onChange={event => setMapping(previous => ({ ...previous, [field.key]: event.target.value }))}>
                                    <option value="">— ne mapat —</option>{fileData.headers.map((header, index) => <option key={`${header}-${index}`} value={header}>{header}</option>)}
                                </select>
                            </label>)}
                        </div>
                    </div>}
                </section>
                <PortfolioExportMenu properties={properties} clients={clients}/>
            </div>
            {fileData && <>
                <div className="flex flex-wrap gap-x-5 gap-y-2 rounded-lg bg-subtle p-3 text-sm" aria-live="polite">
                    <strong>Total: {rows.length}</strong><span>Valide: {valid}</span><span>Conflicte: {conflicts}</span><span>Date lipsă / eronate: {missing}</span>
                </div>
                <PropertyValidationTable rows={rows} onChange={editRow}/>
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={skipErrors} onChange={event => setSkipErrors(event.target.checked)}/>
                        Omite rândurile cu erori nerezolvate</label>
                    <button className="btn" disabled={busy || !importable || unresolved} onClick={importRecords}>
                        {busy ? "Se importă…" : `Importă înregistrările valide (${importable})`}
                    </button>
                </div>
                {unresolved && <p role="alert">Corectează erorile sau activează omiterea rândurilor invalide înainte de import.</p>}
            </>}
            {error && <p role="alert">{error}</p>}
            {message && <p className="notice notice-success" role="status">{message}</p>}
        </section>
    </div>;
}
