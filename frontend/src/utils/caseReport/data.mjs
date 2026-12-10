import { ha } from "../propertyExposure.mjs";

// Date pure pentru raportul PDF al dosarului: alegerea observației, extinderea hărților și textele despre date lipsă.

const R = 6378137;
const sourceKey = value => String(value ?? "").toLowerCase().replace(/[-_ ]/g, "");
export const sourceName = value => ({sentinel1: "Sentinel-1", sentinel2: "Sentinel-2"})[sourceKey(value)] ?? value;
export const utc = value => value ? new Date(value).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "dată necunoscută";

export const toMercator = ([lon, lat]) => [R * lon * Math.PI / 180, R * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];

const statusRank = {"Potențial afectată": 3, "Fără detecție": 2, "Date insuficiente": 1};

// Implicit: observația cu cea mai multă apă pe proprietate, apoi cea mai bine acoperită, apoi cea mai recentă.
export function rankCandidates(candidates) {
    return [...candidates].sort((a, b) =>
        (b.result?.wetHa ?? 0) - (a.result?.wetHa ?? 0)
        || (statusRank[b.result?.status] ?? 0) - (statusRank[a.result?.status] ?? 0)
        || (b.result?.validHa ?? 0) - (a.result?.validHa ?? 0)
        || b.pair.acquired_at.localeCompare(a.pair.acquired_at));
}

export const defaultCandidate = candidates => rankCandidates(candidates)[0] ?? null;

function lonLatExtent(property) {
    if (property.boundary_geojson) {
        const ring = property.boundary_geojson.type === "MultiPolygon" ? property.boundary_geojson.coordinates.flatMap(p=>p[0]) : property.boundary_geojson.coordinates[0];
        return ring.reduce(([w, s, e, n], [x, y]) => [Math.min(w, x), Math.min(s, y), Math.max(e, x), Math.max(n, y)], [180, 90, -180, -90]);
    }
    return [property.longitude, property.latitude, property.longitude, property.latitude];
}

// Aceeași vedere este folosită pentru ambele hărți, deci scara este identică.
export function mapView(property, {width, height, padding = 0.35, minSpan = 600}) {
    const [w, s, e, n] = lonLatExtent(property);
    const [x0, y0] = toMercator([w, s]);
    const [x1, y1] = toMercator([e, n]);
    const lat = (s + n) / 2;
    const perMeter = 1 / Math.cos(lat * Math.PI / 180);
    const spanX = Math.max((x1 - x0) * (1 + 2 * padding), minSpan * perMeter);
    const spanY = Math.max((y1 - y0) * (1 + 2 * padding), minSpan * perMeter);
    return {cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, unitsPerPx: Math.max(spanX / width, spanY / height), width, height, lat};
}

export function project(view, point) {
    const [x, y] = toMercator(point);
    return [(x - view.cx) / view.unitsPerPx + view.width / 2, (view.cy - y) / view.unitsPerPx + view.height / 2];
}

export const metersPerPx = view => view.unitsPerPx * Math.cos(view.lat * Math.PI / 180);

export function scaleBar(view, maxPx) {
    const limit = maxPx * metersPerPx(view);
    const power = 10 ** Math.floor(Math.log10(limit));
    const meters = [5, 2, 1].map(f => f * power).find(m => m <= limit);
    return {meters, px: meters / metersPerPx(view), label: meters >= 1000 ? meters / 1000 + " km" : meters + " m"};
}

// Scara numerică a hărții tipărite, rotunjită la două cifre semnificative.
export function printedScale(view, printedWidthPt) {
    const metersPerMm = metersPerPx(view) * view.width / (printedWidthPt * 25.4 / 72);
    const raw = metersPerMm * 1000;
    const step = 10 ** (Math.floor(Math.log10(raw)) - 1);
    return Math.round(raw / step) * step;
}

const usable = layer => layer?.storage_path && layer.bounds && layer.status === "available";

// Imaginile pentru cele două hărți. Raportul nu inventează imagini: lipsa este raportată explicit.
export function pickImagery(event, pair) {
    const layers = (event.event_layers ?? []).filter(l => l.layer_type === "satellite_image" && usable(l));
    const run = (event.pipeline_runs ?? []).find(r => r.id === pair?.run_id);
    const isS2 = pair && sourceKey(pair.source) === "sentinel2";
    const [scene, baseline] = isS2 ? pair.observation_id.split("__") : [];
    const scenes = sceneDetails(run, pair, scene, baseline);
    const candidates = layers.filter(l => !pair || (l.run_id === pair.run_id && sourceKey(l.source) === sourceKey(pair.source)));
    const baselineProduct = isS2 && baseline && run?.sentinel_products?.find(p => p.source === "sentinel2" && p.layer_type === "true_colour" && p.observation_id === baseline && p.preview_path && p.bounds);
    const before = baselineProduct ? {...baselineProduct,storage_path:baselineProduct.preview_path,privateProduct:true} : candidates.filter(l => l.period === "before" && (!isS2 ||
        matchesScene(l, baseline, scenes.beforeScene?.date_utc)))
        .sort((a, b) => String(b.acquired_at).localeCompare(String(a.acquired_at)))[0] ?? null;
    let during = null;
    if (isS2) {
        const product = (run?.sentinel_products ?? []).find(p => p.layer_type === "true_colour" && p.observation_id === scene && p.preview_path && p.bounds);
        during = product ? {...product, storage_path: product.preview_path, privateProduct: true}
            : candidates.find(l => l.period !== "before" && matchesScene(l, scene, pair.acquired_at, pair.observation_id)) ?? null;
    } else if (pair) {
        during = candidates.find(l => l.observation_id === pair.observation_id && l.period !== "before") ?? null;
    }
    return {before, during, ...scenes};
}

function matchesScene(layer, id, acquiredAt, pairId) {
    if (!id) return false;
    const sameTime = Date.parse(layer.acquired_at) === Date.parse(acquiredAt);
    if (!layer.observation_id) return sameTime;
    return (layer.observation_id === id || layer.observation_id === pairId) &&
        (!layer.acquired_at || !acquiredAt || sameTime);
}

function sceneDetails(run, pair, scene, baseline) {
    const details = run?.source_details ?? {};
    const s2 = details.sentinel2?.scenes ?? {};
    const s1 = (details.sentinel1?.observations ?? []).find(o => o.observation_id === pair?.observation_id);
    const isS2 = pair && sourceKey(pair.source) === "sentinel2";
    return {
        beforeScene: isS2 ? (s2.before?.id === baseline && baseline ? s2.before : baseline ? {id:baseline} : null) : s1?.baseline_scene_ids?.length ? {ids: s1.baseline_scene_ids} : null,
        duringScene: isS2 ? (s2.during?.id === scene ? s2.during : {id:scene, date_utc:pair.acquired_at}) : s1 ? {ids: s1.scene_ids?.length ? s1.scene_ids : [pair.observation_id], valid_coverage_pct: s1.valid_coverage_pct} : null,
    };
}

// ID-urile Copernicus sunt lungi; în raport păstrăm misiunea și ora achiziției.
export function sceneLabel(id) {
    const match = String(id).match(/(?:^|[/_])(S[12][A-D])?[^/]*?(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)/);
    if (!match) return String(id);
    const [, mission, y, mo, d, h, mi] = match;
    return [mission, `${y}-${mo}-${d} ${h}:${mi} UTC`].filter(Boolean).join(" ");
}

export function sceneText(scene, source) {
    if (!scene) return "";
    const ids = scene.ids ?? (scene.id ? [scene.id] : []);
    const scenes = ids.length > 1 ? `${ids.length} scene, ${sceneLabel(ids[0])} – ${sceneLabel(ids.at(-1))}` : ids.length && !scene.date_utc ? sceneLabel(ids[0]) : "";
    return [sourceName(source), scene.date_utc && utc(scene.date_utc), scenes, scene.cloud_cover_pct != null && `nori ${Math.round(scene.cloud_cover_pct)}%`,
        scene.valid_coverage_pct != null && `acoperire validă ${Math.round(scene.valid_coverage_pct)}%`].filter(Boolean).join(" · ");
}

// Explică de ce a fost aleasă implicit observația, fără a sugera apă acolo unde nu s-a detectat.
export function choiceReason(candidate) {
    if (!candidate.isDefault) return "aleasă manual";
    if (candidate.result?.status === "Potențial afectată") return "recomandată: cea mai multă apă detectată pe proprietate";
    if (candidate.result?.status === "Fără detecție") return "recomandată: nicio observație nu a detectat apă pe proprietate; cea mai recentă analizată complet";
    return "recomandată: nicio observație nu acoperă complet proprietatea; cea cu cea mai mare acoperire";
}

export function missingData({property, candidate, imagery}) {
    const items = [];
    if (!property.location_verified) items.push("Localizarea proprietății nu este confirmată, deci rezultatul și suprafețele nu au fost calculate.");
    else if (!property.boundary_geojson) items.push("Proprietatea nu are contur declarat: rezultatul se referă la un singur punct și nu există suprafețe în hectare.");
    if (!candidate) items.push("Nu există nicio observație cu extinderea inundației și acoperirea validă pentru acest eveniment.");
    else if (candidate.error) items.push("Straturile observației alese nu au putut fi citite: " + candidate.error);
    if (!imagery.before) items.push(imagery.beforeScene
        ? `Imaginea dinaintea evenimentului nu este publicată în aplicație (referință: ${sceneText(imagery.beforeScene, candidate?.pair.source)}). Harta „Înainte” arată doar harta de bază OpenStreetMap.`
        : "Nu există imagine satelitară dinaintea evenimentului. Harta „Înainte” arată doar harta de bază OpenStreetMap.");
    if (candidate && !imagery.during) items.push("Imaginea satelitară din timpul evenimentului nu este publicată. Harta „În timpul” arată doar straturile de detecție.");
    if (candidate?.result?.unknownHa > 0) items.push(`${ha(candidate.result.unknownHa)} din proprietate nu au acoperire validă la data observației; pentru această suprafață nu se poate spune dacă a existat apă.`);
    return items;
}

export function limitations({event, property, candidate}) {
    const items = ["Detecția satelitară arată apa vizibilă la momentul achiziției. Nu arată durata, adâncimea sau cauza pagubei; acestea se stabilesc prin verificare pe teren."];
    const source = sourceKey(candidate?.pair.source);
    if (source === "sentinel1") items.push("Sentinel-1 este radar, cu pixeli de aproximativ 10 m. Apa sub vegetație densă sau între clădiri poate fi omisă, iar suprafețele netede uscate (asfalt, sol compactat) pot fi confundate cu apa.");
    if (source === "sentinel2") items.push("Sentinel-2 este optic, cu pixeli de 10 m. Norii și umbrele lor ascund suprafața; acele zone rămân fără acoperire validă.");
    if (candidate?.result?.totalHa != null && candidate.result.totalHa < 0.5)
        items.push("Proprietatea are sub 0,5 ha, adică doar câteva zeci de pixeli; marginile ei sunt incerte la această rezoluție.");
    if (candidate && event.started_at) {
        const hours = Math.round((new Date(candidate.pair.acquired_at) - new Date(event.started_at)) / 36e5);
        // În română numerele care se termină în 00 sau 20–99 cer „de”: „53 de ore”.
        const count = n => n % 100 === 0 && n || n % 100 >= 20 ? `${n} de ore` : `${n} ore`;
        const span = h => count(h) + (h >= 48 ? ` (aproximativ ${Math.round(h / 24)} zile)` : "");
        items.push(hours >= 0
            ? `Imaginea a fost achiziționată la ${span(hours)} după începutul declarat al evenimentului. Vârful inundației poate să fi avut loc la alt moment.`
            : `Imaginea a fost achiziționată cu ${span(-hours)} înainte de începutul declarat al evenimentului.`);
    }
    if (property.boundary_geojson) items.push("Conturul proprietății este cel declarat în aplicație, nu o măsurătoare cadastrală.");
    items.push("Harta de bază OpenStreetMap poate să nu reflecte situația actuală a terenului.");
    return items;
}
