import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { ha } from "../propertyExposure.mjs";
import { choiceReason, sourceName, utc } from "./data.mjs";

const W = 595, H = 842, M = 40, CONTENT = W - 2 * M;
const ink = rgb(.08, .18, .2), teal = rgb(.03, .38, .38), muted = rgb(.38, .45, .47), line = rgb(.82, .86, .87);
const verdictColour = {"Potențial afectată": rgb(.72, .22, .12), "Fără detecție": rgb(.13, .5, .32), "Date insuficiente": rgb(.6, .42, .05)};
const local = value => value ? new Date(value).toLocaleString("ro-RO", {dateStyle: "long", timeStyle: "short", timeZone: "Europe/Bucharest"}) : "nespecificat";
const day = value => value ? new Date(value).toLocaleDateString("ro-RO", {dateStyle: "long", timeZone: "Europe/Bucharest"}) : "în desfășurare";
const pct = (part, total) => total ? new Intl.NumberFormat("ro-RO", {maximumFractionDigits: 1}).format(100 * part / total) + "%" : "";

export async function makeCaseReport(report) {
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const font = await pdf.embedFont(report.fontBytes, {subset: true});
    const caseNo = report.caseId.slice(0, 8).toUpperCase();
    pdf.setTitle(`FloodLens · Raport dosar ${caseNo}`);
    pdf.setCreator("FloodLens");
    let page, y;

    function newPage() {
        page = pdf.addPage([W, H]);
        page.drawRectangle({x: 0, y: H - 52, width: W, height: 52, color: teal});
        page.drawText("FloodLens   /   Raport dosar de teren", {x: M, y: H - 32, size: 15, font, color: rgb(1, 1, 1)});
        const tag = "DOSAR " + caseNo;
        page.drawText(tag, {x: W - M - font.widthOfTextAtSize(tag, 10), y: H - 31, size: 10, font, color: rgb(1, 1, 1)});
        y = H - 80;
    }
    const room = needed => { if (y - needed < 50) newPage(); };
    function wrap(text, size, width) {
        const lines = [];
        for (const paragraph of String(text ?? "").split(/\n/)) {
            let buffer = "";
            for (const word of paragraph.replace(/\s+/g, " ").trim().split(" ")) {
                const next = buffer ? buffer + " " + word : word;
                if (font.widthOfTextAtSize(next, size) <= width) { buffer = next; continue; }
                if (buffer) lines.push(buffer);
                buffer = "";
                for (const ch of word) {
                    if (font.widthOfTextAtSize(buffer + ch, size) > width) { lines.push(buffer); buffer = ""; }
                    buffer += ch;
                }
            }
            lines.push(buffer);
        }
        return lines;
    }
    function text(value, {size = 10, color = ink, x = M, width = CONTENT, gap = 4} = {}) {
        for (const row of wrap(value, size, width)) {
            room(size + gap);
            page.drawText(row, {x, y: y - size, size, font, color});
            y -= size + gap;
        }
    }
    function heading(value) {
        room(40);
        y -= 10;
        page.drawText(value, {x: M, y: y - 13, size: 13, font, color: teal});
        y -= 19;
        page.drawLine({start: {x: M, y}, end: {x: W - M, y}, thickness: .6, color: line});
        y -= 8;
    }
    function fields(rows) {
        for (const [label, value] of rows) {
            const lines = wrap(value || "—", 10, CONTENT - 140);
            room(lines.length * 14);
            page.drawText(label, {x: M, y: y - 10, size: 9, font, color: muted});
            lines.forEach((row, i) => page.drawText(row, {x: M + 140, y: y - 10 - i * 14, size: 10, font, color: ink}));
            y -= lines.length * 14 + 3;
        }
    }
    function bullets(items) {
        for (const item of items) {
            room(14);
            page.drawText("•", {x: M + 2, y: y - 10, size: 10, font, color: teal});
            text(item, {x: M + 14, width: CONTENT - 14});
            y -= 2;
        }
    }

    // Pagina 1 · rezumat
    newPage();
    const {event, property, candidate} = report;
    const result = candidate?.result;
    text(event.title, {size: 20, gap: 6});
    text([property.company_clients?.name, property.name].filter(Boolean).join(" · "), {size: 13, color: muted, gap: 10});
    const status = result?.status ?? "Analiză indisponibilă";
    const reason = candidate?.error ?? result?.reason ?? "Nu există o observație utilizabilă pentru această proprietate.";
    const reasonLines = wrap(reason, 10, CONTENT - 28);
    const boxH = 40 + reasonLines.length * 14;
    page.drawRectangle({x: M, y: y - boxH, width: CONTENT, height: boxH, color: rgb(.95, .97, .97), borderColor: verdictColour[status] ?? muted, borderWidth: 1.2});
    page.drawRectangle({x: M, y: y - boxH, width: 5, height: boxH, color: verdictColour[status] ?? muted});
    page.drawText(status, {x: M + 16, y: y - 24, size: 15, font, color: verdictColour[status] ?? ink});
    reasonLines.forEach((row, i) => page.drawText(row, {x: M + 16, y: y - 42 - i * 14, size: 10, font, color: ink}));
    y -= boxH + 6;
    if (candidate) text(`Observația folosită: ${sourceName(candidate.pair.source)} · ${utc(candidate.pair.acquired_at)} (${choiceReason(candidate)})`, {size: 9, color: muted});

    if (result?.totalHa != null) {
        y -= 6;
        room(66);
        const tiles = [["Suprafață totală", ha(result.totalHa), ""], ["Analizată", ha(result.validHa), pct(result.validHa, result.totalHa)],
            ["Cu apă detectată", ha(result.wetHa), pct(result.wetHa, result.totalHa)], ["Fără acoperire", ha(result.unknownHa), pct(result.unknownHa, result.totalHa)]];
        const tw = (CONTENT - 18) / 4;
        tiles.forEach(([label, value, share], i) => {
            const x = M + i * (tw + 6);
            page.drawRectangle({x, y: y - 58, width: tw, height: 58, color: rgb(.95, .97, .97)});
            page.drawText(label, {x: x + 8, y: y - 16, size: 8.5, font, color: muted});
            page.drawText(value, {x: x + 8, y: y - 36, size: 14, font, color: i === 2 && result.wetHa > 0 ? verdictColour["Potențial afectată"] : ink});
            if (share) page.drawText(share + " din proprietate", {x: x + 8, y: y - 50, size: 8, font, color: muted});
        });
        y -= 66;
    }

    heading("Eveniment");
    fields([["Denumire", event.title], ["Localitate", [event.locality, event.county].filter(Boolean).join(", ")],
        ["Perioadă", `${day(event.started_at)} – ${day(event.ended_at)}`]]);
    heading("Client și proprietate");
    fields([["Client", property.company_clients?.name], ["Contact", [property.company_clients?.email, property.company_clients?.phone].filter(Boolean).join(" · ") || "neînregistrat"],
        ["Proprietate", property.name], ["Adresă", report.address || "nespecificată"],
        ["Geometrie", property.boundary_geojson ? "contur declarat" : property.latitude != null ? `punct ${property.latitude}, ${property.longitude}` : "fără poziție"],
        ["Localizare", property.location_verified ? "confirmată" : "neconfirmată"], ["Dosar deschis", local(report.caseCreatedAt)]]);
    if (report.missing.length) {
        heading("Ce lipsește pentru comparație");
        bullets(report.missing);
    }

    // Pagina 2 · hărțile
    newPage();
    text("Comparație înainte / în timpul inundației", {size: 15, color: teal, gap: 4});
    text(`Ambele hărți au aceeași extindere și aceeași scară: aproximativ 1:${new Intl.NumberFormat("ro-RO").format(report.maps.scale)}.`, {size: 9, color: muted, gap: 8});
    for (const [title, map] of [["Înainte de eveniment", report.maps.before], ["În timpul evenimentului", report.maps.during]]) {
        const image = await pdf.embedJpg(map.bytes);
        const h = CONTENT * image.height / image.width;
        room(h + 50);
        page.drawText(title, {x: M, y: y - 12, size: 11, font, color: ink});
        y -= 18;
        page.drawImage(image, {x: M, y: y - h, width: CONTENT, height: h});
        page.drawRectangle({x: M, y: y - h, width: CONTENT, height: h, borderColor: line, borderWidth: .6});
        y -= h + 4;
        text(map.caption, {size: 8.5, color: muted, gap: 8});
    }
    const legend = [[rgb(.38, .27, .51), "conturul proprietății"], [rgb(.07, .31, .75), "apă detectată în proprietate"],
        [rgb(.6, .75, .9), "apă detectată în zonă"], [rgb(.62, .82, .71), "suprafață analizată"], [rgb(.62, .62, .62), "fără acoperire (hașurat)"]];
    room(16);
    let lx = M;
    for (const [colour, label] of legend) {
        if (lx + 12 + font.widthOfTextAtSize(label, 8) > W - M) { lx = M; y -= 13; }
        page.drawRectangle({x: lx, y: y - 9, width: 9, height: 9, color: colour});
        page.drawText(label, {x: lx + 12, y: y - 8, size: 8, font, color: ink});
        lx += 12 + font.widthOfTextAtSize(label, 8) + 12;
    }
    y -= 16;

    // Surse, limitări, teren
    heading("Sursa și ora imaginilor");
    if (!report.candidates.length) text("Nu există observații procesate pentru acest eveniment.");
    for (const item of report.candidates) {
        const r = item.result;
        const chosen = item.pair.key === candidate?.pair.key ? "  [folosită în raport]" : "";
        text(`${sourceName(item.pair.source)} · ${utc(item.pair.acquired_at)} · ${item.error ? "straturi indisponibile" : r.status}${r?.wetHa != null ? " · apă " + ha(r.wetHa) : ""}${chosen}`, {size: 9.5, gap: 2});
        text(`ID observație ${item.pair.observation_id} · ID rulare ${item.pair.run_id}`, {size: 7.5, color: muted, gap: 6});
    }
    fields([["Imagine înainte", report.maps.before.source], ["Imagine în timpul", report.maps.during.source]]);
    heading("Limitările analizei");
    bullets(report.limitations);

    heading("Observații de teren");
    if (!report.notes.length) text("Nicio observație înregistrată în dosar.", {color: muted});
    for (const note of [...report.notes].reverse()) {
        text(local(note.created_at), {size: 8.5, color: muted, gap: 2});
        text(note.body, {gap: 3});
        y -= 6;
    }
    heading("Fotografii de teren");
    if (!report.photos.length) text("Nicio fotografie încărcată în dosar.", {color: muted});
    for (const [i, photo] of [...report.photos].reverse().entries()) {
        const caption = `Fotografia ${i + 1} · încărcată ${local(photo.created_at)}`;
        if (photo.error) { text(caption + " · nu a putut fi inclusă: " + photo.error, {size: 9, color: muted}); continue; }
        const image = await pdf.embedJpg(photo.bytes);
        const scale = Math.min(CONTENT / image.width, 330 / image.height);
        room(image.height * scale + 24);
        page.drawImage(image, {x: M, y: y - image.height * scale, width: image.width * scale, height: image.height * scale});
        y -= image.height * scale + 4;
        text(caption, {size: 8.5, color: muted, gap: 10});
    }

    const pages = pdf.getPages();
    pages.forEach((p, i) => {
        const footer = `Pagina ${i + 1} din ${pages.length} · Dosar ${caseNo} · generat ${local(report.generatedAt)}`;
        p.drawText(footer, {x: M, y: 24, size: 7.5, font, color: muted});
        p.drawText("Detecția indică expunere potențială, nu constatarea pagubei.", {x: W - M - font.widthOfTextAtSize("Detecția indică expunere potențială, nu constatarea pagubei.", 7.5), y: 24, size: 7.5, font, color: muted});
    });
    return pdf.save();
}
