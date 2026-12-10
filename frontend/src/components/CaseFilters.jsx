import { caseResults } from "../utils/registers.mjs";
import { useState } from "react";
export function useCaseFilters(files, eventTitle, exposures) {
    const [filters, set] = useState({});
    const fields = (f) => ({
        exposure: exposures?.get(f.property_id),
        client: f.client_properties?.company_clients?.name ?? "",
        property: f.client_properties?.name ?? "",
        event: f.flood_events?.title ?? eventTitle ?? "",
        date: f.created_at?.slice(0, 10) ?? "",
    });
    const rows = (files ?? []).map((f) => ({ f, ...fields(f) }));
    const matches = caseResults(rows, filters.exposure && !exposures ? { ...filters, exposure: "" } : filters);
    const update = (k, v) => set({ ...filters, [k]: v });
    const controls = (
        <div className="flex flex-wrap gap-2">
            <label className="field">
                Caută dosar
                <input
                    type="search"
                    value={filters.search ?? ""}
                    onChange={(e) => update("search", e.target.value)}
                />
            </label>
            {Object.entries({
                client: "Client",
                property: "Proprietate",
                ...(!eventTitle ? { event: "Eveniment" } : {}),
                ...(exposures ? { exposure: "Expunere la selecția hărții" } : {}),
            }).map(([k, label]) => (
                <label key={k} className="field">
                    {label}
                    <select value={filters[k] ?? ""} onChange={(e) => update(k, e.target.value)}>
                        <option value="">Toate</option>
                        {[...new Set(rows.map((r) => r[k]).filter(Boolean))]
                            .sort((a, b) => a.localeCompare(b, "ro"))
                            .map((v) => (
                                <option key={v}>{v}</option>
                            ))}
                    </select>
                </label>
            ))}
            {[
                ["from", "De la"],
                ["to", "Până la"],
            ].map(([k, t]) => (
                <label key={k} className="field">
                    {t}
                    <input type="date" value={filters[k] ?? ""} onChange={(e) => update(k, e.target.value)} />
                </label>
            ))}
            <label className="field">
                Ordonează
                <select value={filters.sort ?? "new"} onChange={(e) => update("sort", e.target.value)}>
                    {Object.entries({
                        new: "Cele mai noi",
                        old: "Cele mai vechi",
                        client: "Client",
                        property: "Proprietate",
                        event: "Eveniment",
                        ...(exposures ? { exposure: "Expunere la selecția hărții" } : {}),
                    }).map(([k, v]) => (
                        <option key={k} value={k}>
                            {v}
                        </option>
                    ))}
                </select>
            </label>
            <button className="btn btn-secondary" onClick={() => set({})}>
                Resetează
            </button>
            <small>{matches.length} dosare</small>
        </div>
    );
    return { matches, controls };
}
