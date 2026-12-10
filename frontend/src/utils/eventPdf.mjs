import { sourceText, statusText, productText } from "./productText.mjs";
import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
const n = (v) => (Number.isFinite(v) ? v.toLocaleString("ro-RO", { maximumFractionDigits: 2 }) : "indisponibil");
export async function eventPdf({
    event,
    run,
    company,
    summary: s,
    quality,
    fontBytes,
    infrastructure = [],
    images = [],
    roadMaps = [],
}) {
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const font = await pdf.embedFont(fontBytes, { subset: true }),
        ink = rgb(0.1, 0.19, 0.2),
        blue = rgb(0.06, 0.41, 0.62);
    const title = quality ? "Raport privind calitatea și fiabilitatea datelor" : "Raport general al evenimentului";
    pdf.setTitle(title);
    let page, y;
    function pageStart() {
        page = pdf.addPage([595, 842]);
        y = 752;
        page.drawText("FloodLens   /   Analiză de eveniment", { x: 42, y: 790, font, size: 12, color: blue });
    }
    function room(h) {
        if (y - h < 55) pageStart();
    }
    function line(text, size = 10, color = ink) {
        let buffer = "";
        function flush() {
            room(size + 6);
            page.drawText(buffer, { x: 42, y, font, size, color });
            y -= size + 6;
            buffer = "";
        }
        for (const word of String(text).split(/\s+/)) {
            if (buffer && font.widthOfTextAtSize(buffer + " " + word, size) > 505) flush();
            for (const ch of (buffer ? " " : "") + word) {
                if (font.widthOfTextAtSize(buffer + ch, size) > 505) flush();
                buffer += ch;
            }
        }
        flush();
    }
    function heading(t) {
        room(65);
        y -= 12;
        line(t, 15, blue);
    }
    function bar(label, value, max) {
        line(label);
        room(14);
        if (max > 0 && value > 0)
            page.drawRectangle({
                x: 42,
                y: y - 2,
                width: Math.min(490, (490 * value) / max),
                height: 6,
                color: blue,
            });
        y -= 12;
    }
    const products = run.sentinel_products ?? [];
    pageStart();
    y -= 64;
    line(title, 24);
    line(event.title, 20);
    line([event.locality, event.county].filter(Boolean).join(", "));
    line(company?.name ?? "Eveniment fără portofoliu autorizat");
    line("Perioada: " + [event.started_at, event.ended_at ?? "în desfășurare"].join(" / "));
    line("Generat: " + new Date().toISOString());
    line("Rulare: " + run.id + " · " + statusText(run.status));
    heading("Sinteză");
    line("Zona evenimentului: " + n(s.areaHa) + " ha. Observații cu pereche de straturi: " + s.rows.length + ".");
    line(
        "Acoperire validă cumulată: " +
            (s.rows.some((r) => !r.unavailable)
                ? n(s.validHa) + " ha (" + n((100 * s.validHa) / s.areaHa) + "%)"
                : "indisponibilă") +
            ". Zonele comune sunt numărate o singură dată.",
    );
    if (s.rows.some((r) => !r.unavailable))
        line(
            "Apă detectată cel puțin o dată: " +
                n(s.wetHa) +
                " ha. Suprafață fără observație validă: " +
                n(Math.max(0, s.areaHa - s.validHa)) +
                " ha.",
        );
    if (s.partial) line("Analiză incompletă. Verifică observațiile lipsă înainte de prioritizarea dosarelor.");
    if (s.parcels) {
        line(
            new Set(s.parcels.map((r) => r.p.client_id)).size +
                " clienți · " +
                s.parcels.length +
                " proprietăți în zona evenimentului.",
        );
        for (const name of ["Potențial afectată", "Fără detecție", "Date insuficiente", "Localizare de verificat"])
            line(name + ": " + s.parcels.filter((r) => r.result.status === name).length);
    }
    pageStart();
    heading("Harta zonei analizate");
    const coords = s.boundary.flatMap((p) => p[0]);
    const xs = coords.map((p) => p[0]),
        ys = coords.map((p) => p[1]);
    const w = xs.reduce((a, b) => Math.min(a, b), 180),
        e = xs.reduce((a, b) => Math.max(a, b), -180),
        south = ys.reduce((a, b) => Math.min(a, b), 90),
        north = ys.reduce((a, b) => Math.max(a, b), -90);
    const k = Math.cos(((north + south) * Math.PI) / 360),
        scale = Math.min(490 / Math.max(1e-8, (e - w) * k), 250 / Math.max(1e-8, north - south));
    function vectorMap(layers, legend, lines = []) {
        const height = (north - south) * scale;
        room(height + 55);
        for (const [geom, color] of layers) {
            for (const rings of geom) {
                const path = rings
                    .map(
                        (r) =>
                            r
                                .map(
                                    ([x, lat], i) =>
                                        (i ? "L" : "M") +
                                        ((x - w) * k * scale).toFixed(2) +
                                        " " +
                                        ((north - lat) * scale).toFixed(2),
                                )
                                .join(" ") + " Z",
                    )
                    .join(" ");
                page.drawSvgPath(path, { x: 42, y, color });
            }
        }
        for (const points of lines) {
            if (points.length < 2) continue;
            const path = points
                .map(
                    ([lon, lat], i) =>
                        (i ? "L" : "M") +
                        ((lon - w) * k * scale).toFixed(2) +
                        " " +
                        ((north - lat) * scale).toFixed(2),
                )
                .join(" ");
            page.drawSvgPath(path, { x: 42, y, borderColor: blue, borderWidth: 1 });
        }
        y -= height + 12;
        line(legend, 9);
    }
    vectorMap(
        [
            [s.boundary, rgb(0.85, 0.85, 0.85)],
            [s.valid, rgb(0.61, 0.8, 0.71)],
            [s.wet, blue],
        ],
        "Gri: zona evenimentului. Verde: observată valid. Albastru: apă detectată cel puțin o dată.",
    );
    heading("Cronologia observațiilor");
    for (const r of s.rows) {
        line(sourceText(r.source) + " · " + r.acquired_at + " · " + r.observation_id);
        if (r.unavailable) line("Straturi indisponibile.");
        else {
            bar("Acoperire: " + n(r.validHa) + " ha · apă potențială: " + n(r.wetHa) + " ha", r.validHa, s.areaHa);
            bar("Extindere potențial inundată: " + n(r.wetHa) + " ha", r.wetHa, s.areaHa);
            if (r.change)
                line(
                    "Față de " +
                        r.change.from +
                        " pe " +
                        n(r.change.common) +
                        " ha comune: apariție " +
                        n(r.change.gained) +
                        " ha, persistență " +
                        n(r.change.persistent) +
                        " ha, retragere " +
                        n(r.change.receded) +
                        " ha.",
                );
            if (!quality && r.changeMap) {
                const m = r.changeMap;
                vectorMap(
                    [
                        [s.boundary, rgb(0.85, 0.85, 0.85)],
                        [m.common, rgb(0.9, 0.95, 0.93)],
                        [m.both, blue],
                        [m.appeared, rgb(0.03, 0.54, 0.39)],
                        [m.receded, rgb(0.75, 0.49, 0.18)],
                    ],
                    "Acoperire comună: verde pal. Apă nou detectată: verde. Persistentă: albastru. Retrasă: ocru. Gri: fără comparație.",
                );
            }
        }
    }
    for (const p of products.filter((p) => p.comparison?.common_ha > 0 && p.reference_id)) {
        const d = p.comparison;
        heading("Schimbarea suprafeței apei · Sentinel-2");
        line(p.reference_id + " / " + p.observation_id);
        line(
            "Pe " +
                n(d.common_ha) +
                " ha valide la ambele treceri: apă la referință " +
                n(d.before_water_ha) +
                " ha, apă la observație " +
                n(d.during_water_ha) +
                " ha.",
        );
        line(
            "Apă nou detectată " +
                n(d.gained_ha) +
                " ha · persistentă " +
                n(d.persistent_ha) +
                " ha · retrasă " +
                n(d.receded_ha) +
                " ha. Apa detectată poate include apă permanentă.",
        );
    }
    heading("Calitatea și disponibilitatea datelor");
    for (const [src, state] of Object.entries(run.source_status ?? {}))
        line(sourceText(src) + " · " + statusText(state));
    for (const [source, ha] of Object.entries(s.sourceCoverage ?? {}))
        line(source + " · acoperire cumulată " + n(ha) + " ha.");
    for (const [period, scene] of Object.entries(run.source_details?.sentinel2?.scenes ?? {}))
        line(
            "Sentinel-2 · " +
                period +
                " · " +
                scene.date_utc +
                " · nori pe întreaga scenă: " +
                n(scene.cloud_cover_pct) +
                "%.",
        );
    if (run.source_details?.sentinel2?.analyzable_area_pct != null)
        line(
            "Procent analizabil în zona evenimentului (S2): " +
                n(run.source_details.sentinel2.analyzable_area_pct) +
                "%.",
        );
    line(
        "Sentinel-2: banda verde are rezoluție nativă de 10 m, SWIR de 20 m. Resamplingul nu îmbunătățește rezoluția nativă.",
    );
    const dates = [...new Set(s.rows.map((r) => r.acquired_at))].sort();
    for (let i = 1; i < dates.length; i++)
        line(
            "Interval " +
                dates[i - 1] +
                " / " +
                dates[i] +
                ": " +
                n((Date.parse(dates[i]) - Date.parse(dates[i - 1])) / 86400000) +
                " zile.",
            9,
        );
    for (const obs of run.source_details?.sentinel1?.observations ?? [])
        line("Sentinel-1 · " + obs.observation_id + " · acoperire validă: " + n(obs.valid_coverage_pct) + "%.");
    const acquisitions = new Map();
    for (const r of [
        ...s.rows,
        ...products,
        ...(run.source_details?.sentinel1?.observations ?? []).map((o) => ({ ...o, source: "sentinel1" })),
    ]) {
        if (!["sentinel1", "sentinel2"].includes(r.source) || !r.observation_id || !r.acquired_at) continue;
        const id = r.source === "sentinel2" ? r.observation_id.split("__")[0] : r.observation_id;
        acquisitions.set(r.source + "/" + id, r.source);
    }
    for (const sensor of ["sentinel1", "sentinel2"])
        line(
            sensor + " · achiziții documentate: " + [...acquisitions.values()].filter((v) => v === sensor).length,
        );
    line(
        "Contaminarea prin nori în zona evenimentului și umbrele sunt indisponibile ca procente separate dacă nu sunt raportate de procesare.",
    );
    line(
        "Norii și umbrele limitează imaginile optice. Radarul poate omite apa în vegetație și zone urbane. Acoperirea nu măsoară acuratețea.",
    );
    if (s.parcels)
        line(
            "Proprietăți cu poziție verificată: " +
                s.parcels.filter((r) => r.p.location_verified).length +
                ". Cu contur: " +
                s.parcels.filter((r) => r.p.boundary_geojson).length +
                ".",
        );
    heading("Infrastructură");
    if (!infrastructure.length) line("Rezumat numeric indisponibil.");
    for (const item of infrastructure) line(item.date + " · " + item.text);
    line("OSM poate fi incomplet. Intersecția cu apa indică expunere potențială.");
    if (!quality) {
        for await (const { lines, date } of roadMaps) {
            if (lines?.length) {
                vectorMap(
                    [[s.boundary, rgb(0.9, 0.93, 0.91)]],
                    "Drumuri potențial afectate · " + date + " · segmente OSM în albastru",
                    lines,
                );
            }
        }
    }
    heading("Adâncime estimată");
    const depths = products.filter((p) => p.source === "water_depth");
    if (!depths.length) line("Produs indisponibil.");
    for (const p of depths) {
        line(p.acquired_at + " · Copernicus DEM GLO-30 · estimare experimentală");
        const d = p.depth_stats;
        if (d) {
            line(
                "Medie " +
                    n(d.mean_m) +
                    " m · mediană " +
                    n(d.median_m) +
                    " m · minim " +
                    n(d.min_m) +
                    " m · maxim " +
                    n(d.max_m) +
                    " m. Suprafață validă: " +
                    n(d.valid_ha) +
                    " ha. Inundată fără estimare: " +
                    n(d.flooded_without_depth_ha) +
                    " ha.",
            );
            d.areas_ha.forEach((v, i) =>
                bar(
                    ["0–0,25", "0,25–0,5", "0,5–1", "1–1,5", "1,5–2", "2–3", "Peste 3"][i] +
                        " m · " +
                        n(v) +
                        " ha",
                    v,
                    d.valid_ha,
                ),
            );
        } else line("Statistici numerice indisponibile.");
    }
    heading("Interpretare");
    line(
        "Prioritizează verificarea pe teren a proprietăților potențial afectate. Pentru zonele fără acoperire, caută altă observație sau verifică localizarea parcelei.",
    );
    line(
        "MNDWI compară benzile verde și infraroșu de undă scurtă. Apa permanentă poate fi vizibilă în fiecare imagine. Estimările satelitare nu confirmă o pagubă fizică.",
    );
    if (!quality && s.parcels) {
        heading("Anexă · proprietăți");
        for (const { p, result, history } of s.parcels) {
            room(55);
            line([p.company_clients?.name, p.name, result.status].join(" · "));
            line(p.client_id + " / " + p.id, 8);
            if (result.totalHa != null)
                line(
                    "Apă " +
                        n(result.wetHa) +
                        " ha · analizat " +
                        n(result.validHa) +
                        " ha · neobservat " +
                        n(result.unknownHa) +
                        " ha.",
                );
            for (const h of history ?? [])
                line(h.date + " · " + h.status + (h.wetHa != null ? " · " + n(h.wetHa) + " ha" : ""), 8);
        }
    }
    if (!quality) {
        for await (const { p, img } of images) {
            if (!img) {
                line("Imagine indisponibilă · " + p.source + " · " + (p.acquired_at ?? "dată necunoscută"));
                continue;
            }
            const jpg = await pdf.embedJpg(img.bytes);
            const k = Math.min(490 / jpg.width, 270 / jpg.height);
            room(jpg.height * k + 72);
            line(
                sourceText(p.source) +
                    " · " +
                    (p.acquired_at ?? "dată necunoscută") +
                    " · " +
                    productText(p.layer_type),
                12,
                blue,
            );
            page.drawImage(jpg, { x: 42, y: y - jpg.height * k, width: jpg.width * k, height: jpg.height * k });
            y -= jpg.height * k + 20;
        }
    }
    heading("Inventarul produselor");
    for (const p of [...s.layers, ...products])
        line(
            [
                sourceText(p.source),
                productText(p.layer_type),
                p.acquired_at,
                statusText(p.status) ?? (p.storage_path ? "disponibil" : "indisponibil"),
                p.observation_id,
            ]
                .filter(Boolean)
                .join(" · "),
            9,
        );
    pdf.getPages().forEach((p, i) =>
        p.drawText(i + 1 + " / " + pdf.getPageCount(), { x: 509, y: 27, font, size: 9, color: ink }),
    );
    return pdf.save();
}
