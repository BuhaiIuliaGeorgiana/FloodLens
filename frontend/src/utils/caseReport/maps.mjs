import { project, scaleBar } from "./data.mjs";

// Desenează o hartă în canvas pentru raportul PDF. Rulează doar în browser.

const R = 6378137;
const WORLD = 2 * Math.PI * R;

function loadImage(url) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.onload = () => resolve(image);
        image.onerror = reject;
        image.src = url;
    });
}

async function drawTiles(ctx, view) {
    const zoom = Math.max(0, Math.min(19, Math.ceil(Math.log2(WORLD / (256 * view.unitsPerPx)))));
    const span = WORLD / 2 ** zoom;
    const left = view.cx - view.width / 2 * view.unitsPerPx, top = view.cy + view.height / 2 * view.unitsPerPx;
    const right = view.cx + view.width / 2 * view.unitsPerPx, bottom = view.cy - view.height / 2 * view.unitsPerPx;
    const tile = value => Math.floor((value + WORLD / 2) / span);
    const xs = [tile(left), tile(right)], ys = [Math.floor((WORLD / 2 - top) / span), Math.floor((WORLD / 2 - bottom) / span)];
    const jobs = [];
    for (let x = xs[0]; x <= xs[1]; x++) for (let y = ys[0]; y <= ys[1]; y++) {
        const px = (x * span - WORLD / 2 - left) / view.unitsPerPx, py = (y * span - (WORLD / 2 - top)) / view.unitsPerPx;
        jobs.push(loadImage(`https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`)
            .then(image => ctx.drawImage(image, px, py, span / view.unitsPerPx, span / view.unitsPerPx)));
    }
    const results = await Promise.allSettled(jobs);
    return results.every(r => r.status === "fulfilled");
}

function path(ctx, view, polygons) {
    ctx.beginPath();
    for (const rings of polygons) for (const ring of rings) ring.forEach((point, i) => {
        const [x, y] = project(view, point);
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    });
}

function fill(ctx, view, polygons, style) {
    if (!polygons?.length) return;
    path(ctx, view, polygons);
    ctx.fillStyle = style;
    ctx.fill("evenodd");
}

function hatch(ctx) {
    const tile = document.createElement("canvas");
    tile.width = tile.height = 12;
    const t = tile.getContext("2d");
    t.fillStyle = "rgba(120,120,120,.25)";
    t.fillRect(0, 0, 12, 12);
    t.strokeStyle = "rgba(70,70,70,.7)";
    t.lineWidth = 1.5;
    t.beginPath(); t.moveTo(0, 12); t.lineTo(12, 0); t.stroke();
    return ctx.createPattern(tile, "repeat");
}

function decorations(ctx, view, k) {
    const bar = scaleBar(view, view.width * 0.25);
    const x = 14 * k, y = view.height - 16 * k;
    ctx.fillStyle = "rgba(255,255,255,.85)";
    ctx.fillRect(x - 6 * k, y - 22 * k, bar.px + 12 * k, 30 * k);
    ctx.fillStyle = "#14302f";
    ctx.fillRect(x, y - 4 * k, bar.px, 4 * k);
    ctx.font = `${11 * k}px sans-serif`;
    ctx.fillText(bar.label, x, y - 8 * k);
    const nx = view.width - 24 * k, ny = 16 * k;
    ctx.fillStyle = "rgba(255,255,255,.85)";
    ctx.fillRect(nx - 13 * k, ny - 4 * k, 26 * k, 40 * k);
    ctx.fillStyle = "#14302f";
    ctx.beginPath(); ctx.moveTo(nx, ny); ctx.lineTo(nx + 7 * k, ny + 18 * k); ctx.lineTo(nx - 7 * k, ny + 18 * k); ctx.fill();
    ctx.textAlign = "center";
    ctx.fillText("N", nx, ny + 32 * k);
    ctx.textAlign = "right";
    ctx.font = `${9 * k}px sans-serif`;
    ctx.fillStyle = "rgba(255,255,255,.85)";
    const credit = "© OpenStreetMap contributors · Copernicus Sentinel data";
    ctx.fillRect(view.width - ctx.measureText(credit).width - 8 * k, view.height - 14 * k, ctx.measureText(credit).width + 8 * k, 14 * k);
    ctx.fillStyle = "#333";
    ctx.fillText(credit, view.width - 4 * k, view.height - 4 * k);
    ctx.textAlign = "left";
}

function banner(ctx, view, text, k) {
    ctx.font = `${13 * k}px sans-serif`;
    const w = ctx.measureText(text).width + 20 * k;
    ctx.fillStyle = "rgba(255,255,255,.9)";
    ctx.fillRect((view.width - w) / 2, 12 * k, w, 26 * k);
    ctx.fillStyle = "#8a3b12";
    ctx.textAlign = "center";
    ctx.fillText(text, view.width / 2, 30 * k);
    ctx.textAlign = "left";
}

// layers: {imageUrl, imageBounds, flood, valid, wet, unknown, missingImage}
export async function renderMap(view, property, layers, k) {
    const canvas = document.createElement("canvas");
    canvas.width = view.width; canvas.height = view.height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#e8eeee";
    ctx.fillRect(0, 0, view.width, view.height);
    const tiles = await drawTiles(ctx, view);
    let imageOk = false;
    if (layers.imageUrl) {
        try {
            const image = await loadImage(layers.imageUrl);
            const [w, s, e, n] = layers.imageBounds;
            const [x0, y0] = project(view, [w, n]), [x1, y1] = project(view, [e, s]);
            ctx.drawImage(image, x0, y0, x1 - x0, y1 - y0);
            imageOk = true;
        } catch { /* raportat mai jos ca imagine indisponibilă */ }
    }
    fill(ctx, view, layers.flood, "rgba(30,110,200,.28)");
    fill(ctx, view, layers.valid, "rgba(40,150,95,.30)");
    fill(ctx, view, layers.wet, "rgba(18,80,190,.75)");
    if (layers.unknown?.length) fill(ctx, view, layers.unknown, hatch(ctx));
    ctx.lineWidth = 2.5 * k;
    ctx.strokeStyle = "#614582";
    if (property.boundary_geojson) {
        path(ctx, view, property.boundary_geojson.type === "MultiPolygon" ? property.boundary_geojson.coordinates : [property.boundary_geojson.coordinates]);
        ctx.stroke();
    } else if (property.longitude != null) {
        const [x, y] = project(view, [property.longitude, property.latitude]);
        ctx.beginPath(); ctx.arc(x, y, 7 * k, 0, 2 * Math.PI);
        ctx.fillStyle = "rgba(97,69,130,.35)"; ctx.fill(); ctx.stroke();
    }
    if (layers.imageUrl && !imageOk) banner(ctx, view, "Imaginea satelitară nu a putut fi încărcată", k);
    else if (layers.missingImage) banner(ctx, view, layers.missingImage, k);
    decorations(ctx, view, k);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.9));
    return {bytes: new Uint8Array(await blob.arrayBuffer()), tiles, imageOk};
}

// Fotografiile sunt convertite în JPEG (pdf-lib nu acceptă WebP) și micșorate pentru un PDF ușor.
export async function photoJpeg(url, max = 1600) {
    const response = await fetch(url);
    if (!response.ok) throw new Error("Fotografia nu a putut fi descărcată.");
    const bitmap = await createImageBitmap(await response.blob());
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
    try {canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);} finally {bitmap.close();}
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.85));
    return {bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height};
}

