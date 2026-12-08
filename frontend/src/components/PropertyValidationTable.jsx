import { PORTFOLIO_FIELDS } from "../utils/portfolioImport.mjs";

const actions = [
    ["skip", "Omite"],
    ["update", "Actualizează"],
    ["new", "Importă drept nouă"],
];

export default function PropertyValidationTable({ rows, onChange }) {
    return <>
        <div className="overflow-x-auto">
            <table className="table min-w-[1050px]">
                <thead><tr><th>Status</th>{PORTFOLIO_FIELDS.map(field => <th key={field.key}>{field.label}</th>)}<th>Conflict</th><th>Acțiune</th></tr></thead>
                <tbody>{rows.map(row => <tr key={row.index} className={row.errors.length ? "bg-danger-soft/40" : row.duplicate || row.duplicateInFile !== null ? "bg-warning-soft/40" : ""}>
                    <td><span className={`badge ${row.errors.length ? "badge-danger" : row.duplicate || row.duplicateInFile !== null ? "badge-warning" : "badge-success"}`}>
                        {row.errors.length ? "Eroare" : row.duplicate || row.duplicateInFile !== null ? "Conflict" : "Valid"}
                    </span>{row.errors.length > 0 && <p className="mt-1 max-w-48 text-xs text-danger">{row.errors.join(" ")}</p>}</td>
                    {PORTFOLIO_FIELDS.map(field => <td key={field.key}>
                        <input aria-label={`${field.label}, rândul ${row.index + 2}`} value={field.key === "area_ha" ? row.record.area_ha ?? "" : row.record[field.key]}
                            type="text" inputMode={field.key === "area_ha" ? "decimal" : undefined}
                            onChange={event => onChange(row.index, field.key, event.target.value)} className="min-w-32"/>
                    </td>)}
                    <td>{row.duplicate || row.duplicateInFile !== null ? `Potrivire: ${row.duplicateName}` : "—"}</td>
                    <td>{row.duplicate || row.duplicateInFile !== null ? <select aria-label={`Acțiune conflict, rândul ${row.index + 2}`} value={row.duplicateAction}
                        onChange={event => onChange(row.index, "duplicateAction", event.target.value)}>
                        {actions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select> : "—"}</td>
                </tr>)}</tbody>
            </table>
        </div>
    </>;
}
