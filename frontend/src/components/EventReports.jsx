import { useEffect, useRef, useState } from "react";
import { eventProperties } from "../services/caseFileService";
import { loadLayerPolygons } from "../services/propertyService";
import { photoJpeg } from "../utils/caseReport/maps.mjs";
import { eventSummary } from "../utils/eventSummary.mjs";
import { eventPdf } from "../utils/eventPdf.mjs";
import { productUrl } from "./SentinelMapLayer";
import { displayError } from "../utils/displayError.mjs";

export default function EventReports({ event, run, company }) {
    const [busy, setBusy] = useState(false),
        [error, setError] = useState(""),
        lock = useRef(false),
        controller = useRef(null);
    useEffect(() => () => controller.current?.abort(), []);
    async function download(quality) {
        if (lock.current) return;
        lock.current = true;
        const ctrl = new AbortController();
        controller.current = ctrl;
        setBusy(true);
        setError("");
        try {
            const parcels = company ? await eventProperties(event.id, company.id) : null;
            const summary = await eventSummary(event, run, parcels, (l) => loadLayerPolygons(l, ctrl.signal));
            const infrastructure = [];
            for (const p of [
                ...(run.sentinel_products ?? []).map((p) => ({ ...p, privateProduct: true })),
                ...summary.layers,
            ]) {
                if (!["exposure_summary", "road_summary"].includes(p.layer_type) || !p.storage_path) continue;
                try {
                    const res = await fetch(await productUrl(p, p.storage_path), { signal: ctrl.signal });
                    if (!res.ok) continue;
                    const d = await res.json();
                    infrastructure.push({
                        date: p.acquired_at ?? "",
                        text:
                            p.layer_type === "road_summary"
                                ? "Segmente analizate: " +
                                  (d.segments_total ?? "indisponibil") +
                                  " · segmente potențial afectate: " +
                                  (d.segments_affected ?? "indisponibil") +
                                  " · lungime potențial afectată: " +
                                  (d.affected_m ?? "indisponibil") +
                                  " m"
                                : "Clădiri potențial expuse: " +
                                  (d.buildings_exposed ?? "indisponibil") +
                                  " · drumuri: " +
                                  (d.roads_exposed_km ?? "indisponibil") +
                                  " km",
                    });
                } catch (e) {
                    if (ctrl.signal.aborted) throw e;
                    console.warn("Infrastructure summary unavailable");
                }
            }
            const font = await fetch(import.meta.env.BASE_URL + "fonts/dossier.ttf", { signal: ctrl.signal });
            if (!font.ok) throw Error("Font");
            const previews = [
                ...(run.sentinel_products ?? [])
                    .filter((p) => p.layer_type === "true_colour" && p.preview_path)
                    .map((p) => ({ ...p, privateProduct: true })),
                ...summary.layers.filter(
                    (p) =>
                        p.kind === "image" &&
                        p.status === "available" &&
                        ["satellite_image", "water_depth", "water_depth_m"].includes(p.layer_type),
                ),
            ];
            const seen = new Set();
            async function* images() {
                for (const p of previews) {
                    const path = p.preview_path ?? p.storage_path;
                    if (!path || seen.has(path) || !/\.png$/i.test(path)) continue;
                    seen.add(path);
                    ctrl.signal.throwIfAborted();
                    let img = null;
                    try {
                        img = await photoJpeg(await productUrl(p, path), 1000);
                    } catch {
                        console.warn("Report preview unavailable");
                    }
                    yield { p, img };
                }
            }
            async function* roadMaps() {
                for (const p of summary.layers.filter(
                    (p) => p.layer_type === "road_affected" && p.status === "available" && p.storage_path,
                )) {
                    let lines = null;
                    try {
                        const res = await fetch(await productUrl(p, p.storage_path), { signal: ctrl.signal });
                        if (res.ok) {
                            const data = await res.json();
                            lines = data.features.flatMap((f) =>
                                f.geometry?.type === "MultiLineString"
                                    ? f.geometry.coordinates
                                    : f.geometry?.type === "LineString"
                                      ? [f.geometry.coordinates]
                                      : [],
                            );
                        }
                    } catch (e) {
                        if (ctrl.signal.aborted) throw e;
                        console.warn("Road geometry unavailable");
                    }
                    yield { lines, date: p.acquired_at };
                }
            }
            const bytes = await eventPdf({
                roadMaps: roadMaps(),
                images: images(),
                event,
                run,
                company,
                summary,
                quality,
                fontBytes: await font.arrayBuffer(),
                infrastructure,
            });
            if (ctrl.signal.aborted) return;
            const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
            const a = document.createElement("a");
            a.href = url;
            a.download = "FloodLens-" + (quality ? "calitate" : "eveniment") + "-" + run.id + ".pdf";
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
        } catch (e) {
            if (!ctrl.signal.aborted) {
                console.error("Event PDF", e);
                setError(
                    displayError(e, "Raportul nu a putut fi generat. Verifică accesul la date și reîncearcă."),
                );
            }
        } finally {
            lock.current = false;
            if (!ctrl.signal.aborted) setBusy(false);
        }
    }
    return (
        <section id="rapoarte" className="card grid gap-3">
            <h2>Rapoarte</h2>
            {["ready", "partial"].includes(run?.status) ? (
                <>
                    <p>Toate observațiile rulării {run.id.slice(0, 8)}, indiferent de data selectată pe hartă.</p>
                    <div className="flex flex-wrap gap-2">
                        <button className="btn" disabled={busy} onClick={() => download(false)}>
                            Descarcă raportul general al evenimentului
                        </button>
                        <button className="btn btn-secondary" disabled={busy} onClick={() => download(true)}>
                            Descarcă raportul privind calitatea datelor
                        </button>
                    </div>
                </>
            ) : (
                <p>Selectează o rulare finalizată sau parțială.</p>
            )}
            {busy && <p role="status">Se verifică observațiile și se pregătește PDF-ul…</p>}
            {error && <p role="alert">{error}</p>}
        </section>
    );
}
