import clip from "polygon-clipping";
import { supabase } from "../config/supabase";
import { productUrl } from "../components/SentinelMapLayer";
import { addressOf, loadLayerPolygons, readResult } from "./propertyService";
import { fieldNotes, fieldPhotos, photoUrl } from "./caseFileService";
import { assessProperty, observationPairs } from "../utils/propertyExposure.mjs";
import { defaultCandidate, limitations, mapView, missingData, pickImagery, printedScale, rankCandidates, sceneText, sourceName, utc } from "../utils/caseReport/data.mjs";

const MAP = {width: 1545, height: 780, printedWidth: 515, k: 3};

// Evaluează proprietatea pentru fiecare observație a evenimentului; rezultatul alimentează alegerea din dosar.
export async function caseReportCandidates(event, file) {
    const property = await readResult(supabase.from("client_properties")
        .select("*,company_clients(name,email,phone)").eq("id", file.property_id).single());
    const candidates = await Promise.all(observationPairs(event.event_layers ?? []).map(async pair => {
        try {
            const [coverage, flood] = await Promise.all([loadLayerPolygons(pair.parts.valid_coverage[0]), loadLayerPolygons(pair.parts.flood_extent[0])]);
            return {pair, coverage, flood, result: assessProperty(property, coverage, flood)};
        } catch (error) {
            return {pair, error: error.message};
        }
    }));
    const ranked = rankCandidates(candidates);
    return {property, candidates: ranked, defaultKey: defaultCandidate(ranked)?.pair.key ?? ""};
}

async function imageUrl(layer) {
    if (!layer) return null;
    return layer.privateProduct ? productUrl(layer, layer.storage_path)
        : supabase.storage.from("public-demo-layers").getPublicUrl(layer.storage_path).data.publicUrl;
}

function imageSource(layer, scene, source) {
    if (scene) return (layer ? "" : "nepublicată · ") + sceneText(scene, source);
    if (layer) return [sourceName(layer.source), layer.acquired_at && utc(layer.acquired_at)].filter(Boolean).join(" · ");
    return "indisponibilă";
}

export async function downloadCaseReport({event, file, property, candidates, selectedKey, onProgress = () => {}}) {
    const found = candidates.find(c => c.pair.key === selectedKey);
    const candidate = found ? {...found, isDefault: selectedKey === candidates[0]?.pair.key} : null;
    const imagery = pickImagery(event, candidate?.pair);
    const result = candidate?.result;

    onProgress("Se desenează hărțile…");
    const {renderMap, photoJpeg} = await import("../utils/caseReport/maps.mjs");
    const view = mapView(property, MAP);
    const parcel = property.boundary_geojson?.coordinates;
    const unknown = parcel && result?.valid ? clip.difference(parcel, ...(result.valid.length ? [result.valid] : [])) : [];
    const [before, during] = await Promise.all([
        renderMap(view, property, {imageUrl: await imageUrl(imagery.before), imageBounds: imagery.before?.bounds,
            missingImage: imagery.before ? null : "Imagine dinaintea evenimentului indisponibilă"}, MAP.k),
        renderMap(view, property, {imageUrl: await imageUrl(imagery.during), imageBounds: imagery.during?.bounds,
            flood: candidate?.flood, valid: result?.valid, wet: result?.wet, unknown,
            missingImage: !candidate ? "Nicio observație disponibilă" : imagery.during ? null : "Imagine satelitară indisponibilă · doar straturi de detecție"}, MAP.k),
    ]);
    const missing = missingData({property, candidate, imagery});
    if (!before.tiles || !during.tiles) missing.push("Harta de bază OpenStreetMap nu s-a încărcat complet; fundalul hărților poate fi gol.");

    onProgress("Se pregătesc fotografiile…");
    const [notes, photoRows] = await Promise.all([fieldNotes(file.id), fieldPhotos(file.id)]);
    const photos = await Promise.all(photoRows.map(async row => {
        try { return {created_at: row.created_at, ...await photoJpeg(await photoUrl(file.id, row.name))}; }
        catch (error) { return {created_at: row.created_at, error: error.message}; }
    }));

    onProgress("Se generează PDF-ul…");
    const response = await fetch(import.meta.env.BASE_URL + "fonts/dossier.ttf");
    if (!response.ok) throw new Error("Fontul raportului nu a putut fi încărcat.");
    const {makeCaseReport} = await import("../utils/caseReport/pdf.mjs");
    const source = candidate?.pair.source;
    const bytes = await makeCaseReport({
        event, property, candidate, candidates, notes, photos, missing,
        address: addressOf(property), caseId: file.id, caseCreatedAt: file.created_at, generatedAt: new Date(),
        limitations: limitations({event, property, candidate}),
        fontBytes: await response.arrayBuffer(),
        maps: {
            scale: printedScale(view, MAP.printedWidth),
            before: {bytes: before.bytes, source: imageSource(imagery.before, imagery.beforeScene, source),
                caption: imagery.before ? imageSource(imagery.before, imagery.beforeScene, source) : "Fără imagine satelitară: hartă de bază OpenStreetMap și conturul proprietății."},
            during: {bytes: during.bytes, source: candidate ? imageSource(imagery.during, imagery.duringScene, source) : "indisponibilă",
                caption: candidate ? "Imagine: " + imageSource(imagery.during, imagery.duringScene, source) : "Nicio observație disponibilă."},
        },
    });
    const url = URL.createObjectURL(new Blob([bytes], {type: "application/pdf"}));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `FloodLens-dosar-${file.id.slice(0, 8)}-${new Date().toISOString().slice(0, 10)}.pdf`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
}
