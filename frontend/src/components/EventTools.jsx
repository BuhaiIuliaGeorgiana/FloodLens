import { sourceText, statusText, productText } from "../utils/productText.mjs";
import { catalogResults } from "../utils/registers.mjs";
import { useEffect, useState } from "react";
import { layerLabel, periodLabel } from "../utils/sentinelLabels";
import { productUrl } from "./SentinelMapLayer";
import { displayError } from "../utils/displayError.mjs";

export const terms = {
    "Sentinel-1": "Radarul observă suprafața și pe timp noros. Vegetația și clădirile pot ascunde apa.",
    "Sentinel-2": "Imaginile optice surprind terenul în mai multe benzi spectrale. Norii limitează observația.",
    RGB: "Imagine în culori naturale, formată din benzile roșu, verde și albastru.",
    MNDWI: "Indice calculat din verde și infraroșu de undă scurtă. Valorile mari pot indica apă.",
    "VV și VH": "Polarizări radar. Descriu modul în care semnalul este emis și recepționat.",
    "Extinderea inundației": "Zona în care analiza a identificat o posibilă inundație.",
    "Acoperire validă": "Suprafața pentru care observația conține date utilizabile.",
    DEM: "Model digital de elevație folosit pentru estimarea altitudinii.",
    "Adâncime estimată": "Diferență modelată între nivelul apei și altitudinea terenului.",
    OpenStreetMap: "Cartografie colaborativă. Unele drumuri sau clădiri pot lipsi.",
    "Copernicus EMS": "Serviciul european de cartografiere a situațiilor de urgență.",
};
export function Glossary({ names }) {
    return (
        <div className="flex flex-wrap gap-3">
            {names.map((name) => (
                <details key={name}>
                    <summary>{name} ⓘ</summary>
                    <small>{terms[name]}</small>
                </details>
            ))}
        </div>
    );
}

export function Catalog({ layers, products, run }) {
    const [filters, setFilters] = useState(run ? { run: run.id } : {}),
        [sort, setSort] = useState("date"),
        [page, setPage] = useState(0),
        [error, setError] = useState("");
    const rows = [...layers, ...products].map((p, i) => ({
        p,
        i,
        name: layerLabel(p),
        source: sourceText(p.source),
        type: productText(p.layer_type),
        status: statusText(p.status) ?? (p.storage_path ? (p.warning ? "Parțial" : "Disponibil") : "Indisponibil"),
        date: p.acquired_at ? new Date(p.acquired_at).toISOString().slice(0, 10) : "",
        run: p.run_id ?? (p.privateProduct ? run?.id : ""),
    }));
    const update = (k, v) => {
        setFilters({ ...filters, [k]: v });
        setPage(0);
    };
    const matches = catalogResults(rows, filters, sort);
    const current = Math.min(page, Math.max(0, Math.ceil(matches.length / 15) - 1));
    async function open(p) {
        setError("");
        const tab = window.open("about:blank", "_blank");
        if (tab) tab.opener = null;
        try {
            const url = await productUrl(p, p.storage_path);
            if (tab) tab.location.href = url;
            else window.location.assign(url);
        } catch (e) {
            tab?.close();
            console.error("Product download", e);
            setError(displayError(e, "Fișierul nu s-a deschis. Verifică accesul și reîncearcă."));
        }
    }
    return (
        <section id="produse" className="card grid gap-3">
            <h2>Produse și date procesate</h2>
            <div className="flex flex-wrap gap-2">
                <label className="field">
                    Caută produs
                    <input
                        type="search"
                        value={filters.name ?? ""}
                        onChange={(e) => update("name", e.target.value)}
                    />
                </label>
                {Object.entries({
                    source: "Sursă",
                    type: "Tip",
                    status: "Stare",
                    date: "Data UTC",
                    run: "Rulare",
                }).map(([k, label]) => (
                    <label key={k} className="field">
                        {label}
                        <select value={filters[k] ?? ""} onChange={(e) => update(k, e.target.value)}>
                            <option value="">Toate</option>
                            {[...new Set(rows.map((r) => r[k]).filter(Boolean))].sort().map((v) => (
                                <option key={v} value={v}>
                                    {k === "run" ? v.slice(0, 8) : v}
                                </option>
                            ))}
                        </select>
                    </label>
                ))}
                <label className="field">
                    Ordonează
                    <select
                        value={sort}
                        onChange={(e) => {
                            setSort(e.target.value);
                            setPage(0);
                        }}
                    >
                        {Object.entries({ date: "Data ↓", source: "Sursă", name: "Nume", status: "Stare" }).map(
                            ([k, v]) => (
                                <option key={k} value={k}>
                                    {v}
                                </option>
                            ),
                        )}
                    </select>
                </label>
                <button
                    className="btn btn-secondary"
                    onClick={() => {
                        setFilters({});
                        setPage(0);
                    }}
                >
                    Resetează filtrele
                </button>
            </div>
            <p>
                {matches.length} din {rows.length} produse
            </p>
            {error && <p role="alert">{error}</p>}
            <div className="overflow-x-auto">
                <table className="table">
                    <thead>
                        <tr>
                            {[
                                "Sursă",
                                "Produs și detalii",
                                "Tip",
                                "Achiziție UTC",
                                "Perioadă",
                                "Stare",
                                "Rulare",
                                "Fișier",
                            ].map((t) => (
                                <th key={t}>{t}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {matches
                            .slice(current * 15, current * 15 + 15)
                            .map(({ p, i, name, source, type, status, run: id }) => (
                                <tr key={i}>
                                    <td>{source}</td>
                                    <td>
                                        <details>
                                            <summary>{name}</summary>
                                            <small>
                                                {[
                                                    p.observation_id,
                                                    p.format,
                                                    p.bounds?.join(", "),
                                                    p.resolution && p.resolution + " m",
                                                    p.warning,
                                                    p.reason &&
                                                        displayError(
                                                            p.reason,
                                                            "Produs indisponibil pentru această observație.",
                                                        ),
                                                ]
                                                    .filter(Boolean)
                                                    .join(" · ") || "Fără metadate suplimentare."}
                                            </small>
                                        </details>
                                    </td>
                                    <td>{type}</td>
                                    <td>
                                        {p.acquired_at
                                            ? new Date(p.acquired_at).toLocaleString("ro-RO", { timeZone: "UTC" })
                                            : "—"}
                                    </td>
                                    <td>{periodLabel(p.period) ?? "—"}</td>
                                    <td>{status}</td>
                                    <td title={id}>{id?.slice(0, 8) ?? "—"}</td>
                                    <td>
                                        {p.storage_path && (
                                            <button className="btn btn-secondary btn-sm" onClick={() => open(p)}>
                                                Deschide
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                    </tbody>
                </table>
            </div>
            {matches.length > 15 && (
                <div>
                    <button disabled={!current} onClick={() => setPage(current - 1)}>
                        Anterior
                    </button>{" "}
                    · {current + 1}/{Math.ceil(matches.length / 15)} ·{" "}
                    <button disabled={(current + 1) * 15 >= matches.length} onClick={() => setPage(current + 1)}>
                        Următor
                    </button>
                </div>
            )}
            <Glossary
                names={[
                    "Sentinel-1",
                    "Sentinel-2",
                    "VV și VH",
                    "Extinderea inundației",
                    "Acoperire validă",
                    "OpenStreetMap",
                    "Copernicus EMS",
                ]}
            />
        </section>
    );
}
export function SectionNav({ sections }) {
    const [active, setActive] = useState("");
    useEffect(() => {
        const update = () => {
            const ids = sections.filter(
                ([id]) => (document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) < 145,
            );
            setActive((ids.at(-1) ?? sections[0])[0]);
        };
        update();
        window.addEventListener("scroll", update, { passive: true });
        return () => window.removeEventListener("scroll", update);
    }, [sections]);
    return (
        <nav className="fl-event-nav" aria-label="Secțiunile evenimentului">
            {sections.map(([id, text]) => (
                <a key={id} href={"#" + id} aria-current={active === id ? "location" : undefined}>
                    {text}
                </a>
            ))}
        </nav>
    );
}
export const depthLabels = ["0–0,25", "0,25–0,50", "0,50–1", "1–1,50", "1,50–2", "2–3", "Peste 3"];
export function DepthPanel({ products }) {
    const rows = products
        .filter((p) => p.source === "water_depth")
        .sort((a, b) => String(a.acquired_at).localeCompare(String(b.acquired_at)));
    const comparable = new Map();
    for (const p of rows) {
        if (!p.depth_stats?.footprint || !p.acquired_at) continue;
        const key = p.mask_source + "/" + p.depth_stats.footprint;
        comparable.set(key, [...(comparable.get(key) ?? []), p]);
    }
    return (
        <section className="card grid gap-3" id="adancime">
            <h2>Adâncimea estimată a apei</h2>
            <Glossary names={["DEM", "Adâncime estimată"]} />
            {!rows.length && <p>Rularea selectată nu conține estimări de adâncime.</p>}
            {rows.map((p, i) => {
                const s = p.depth_stats;
                return (
                    <div key={i}>
                        <h3>
                            {p.acquired_at} · {p.mask_source}
                        </h3>
                        {s ? (
                            <>
                                <p>
                                    Suprafață estimată {s.valid_ha.toFixed(2)} ha · minim {s.min_m.toFixed(2)} m ·
                                    medie {s.mean_m.toFixed(2)} m · mediană {s.median_m.toFixed(2)} m · maxim{" "}
                                    {s.max_m.toFixed(2)} m
                                </p>
                                <p>
                                    Suprafață inundată fără estimare:{" "}
                                    {s.flooded_without_depth_ha == null
                                        ? "indisponibilă"
                                        : s.flooded_without_depth_ha.toFixed(2) + " ha"}
                                </p>
                                {s.areas_ha.map((v, j) => (
                                    <div key={j} className="fl-depth-row">
                                        <span>{depthLabels[j]} m</span>
                                        <meter min={0} max={s.valid_ha} value={v} />
                                        <span>
                                            {v.toFixed(2)} ha · {((100 * v) / s.valid_ha).toFixed(1)}%
                                        </span>
                                    </div>
                                ))}
                            </>
                        ) : (
                            <p>Distribuția numerică nu este disponibilă pentru acest produs istoric.</p>
                        )}
                    </div>
                );
            })}
            {[...comparable.entries()]
                .filter(([, items]) => new Set(items.map((p) => p.acquired_at)).size > 1)
                .map(([key, items]) => (
                    <div key={key}>
                        <h3>Evoluție pe aceeași suprafață validă</h3>
                        {items.map((p) => (
                            <div key={p.acquired_at}>
                                <b>{p.acquired_at}</b>
                                {[
                                    ["Medie", "mean_m"],
                                    ["Mediană", "median_m"],
                                    ["Maxim", "max_m"],
                                ].map(([label, field]) => (
                                    <div className="fl-depth-row" key={field}>
                                        <span>{label}</span>
                                        <meter
                                            min={0}
                                            max={Math.max(...items.map((i) => i.depth_stats.max_m))}
                                            value={p.depth_stats[field]}
                                        />
                                        <span>{p.depth_stats[field].toFixed(2)} m</span>
                                    </div>
                                ))}
                            </div>
                        ))}
                    </div>
                ))}
            <small>
                Estimare experimentală pe baza Copernicus DEM GLO-30. Procentele folosesc numai pixelii cu estimări
                valide peste 1 cm.
            </small>
        </section>
    );
}
