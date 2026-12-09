import { useMemo, useState } from "react";
import { exportPortfolio } from "../services/portfolioExportService";
import { selectPortfolioRows } from "../utils/portfolioExport.mjs";

export default function PortfolioExportMenu({ properties, clients = [] }) {
    const [format, setFormat] = useState("xlsx");
    const [filter, setFilter] = useState("all");
    const [clientId, setClientId] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const hasExposure = properties.some(row => row.status);
    const clientOptions = useMemo(() => {
        const options = new Map(clients.map(client => [client.id, client.name]));
        properties.forEach(row => {
            if (row.client_id && !options.has(row.client_id))
                options.set(row.client_id, row.company_clients?.name ?? row.client_name ?? "Client");
        });
        return [...options].sort((a, b) => a[1].localeCompare(b[1], "ro"));
    }, [clients, properties]);
    const selected = selectPortfolioRows(properties, filter, clientId);

    async function download() {
        setBusy(true);
        setError("");
        try {
            await exportPortfolio(selected, format);
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    }

    return <div className="grid gap-3">
        <h3 className="font-semibold">Exportă portofoliul și analiza</h3>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(180px,100%),1fr))] gap-3">
            <label className="field">Format<select value={format} onChange={event => setFormat(event.target.value)}>
                <option value="xlsx">Excel (.xlsx)</option><option value="csv">CSV</option><option value="geojson">GeoJSON</option>
            </select></label>
            <label className="field">Proprietăți<select value={filter} onChange={event => setFilter(event.target.value)}>
                <option value="all">Toate proprietățile</option>
                <option value="exposed" disabled={!hasExposure}>Doar afectate / expuse</option>
                <option value="client">Client selectat</option>
            </select></label>
            {filter === "client" && <label className="field">Client<select value={clientId} onChange={event => setClientId(event.target.value)}>
                <option value="">Alege clientul</option>
                {clientOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select></label>}
        </div>
        {!hasExposure && <p className="hint">Filtrul de expunere este disponibil după încărcarea rezultatelor din analiza unui eveniment.</p>}
        {format === "geojson" && <p className="hint">GeoJSON include proprietățile cu un contur de parcelă înregistrat.</p>}
        {error && <p role="alert">{error}</p>}
        <button className="btn btn-secondary justify-self-start" disabled={busy || !selected.length || (filter === "client" && !clientId)} onClick={download}>
            {busy ? "Se pregătește exportul…" : `Descarcă ${format.toUpperCase()} (${selected.length})`}
        </button>
    </div>;
}
