import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { eventSummary } from "../src/utils/eventSummary.mjs";
import { eventPdf } from "../src/utils/eventPdf.mjs";
import { displayError } from "../src/utils/displayError.mjs";
const boundary = {
    type: "Polygon",
    coordinates: [
        [
            [27, 45],
            [28, 45],
            [28, 46],
            [27, 46],
            [27, 45],
        ],
    ],
};
const run = {
    id: "current",
    status: "partial",
    source_details: {
        sentinel1: {
            observations: ["a", "b"].map((observation_id) => ({
                observation_id,
                comparison: { relative_orbit: 12, direction: "ASCENDING", mode: "IW" },
            })),
        },
    },
};
const pair = (id, day, run_id) =>
    ["valid_coverage", "flood_extent"].map((layer_type) => ({
        observation_id: id,
        source: "sentinel1",
        acquired_at: day,
        kind: "geojson",
        storage_path: id,
        run_id,
        status: "available",
        layer_type,
    }));
const event = {
    title: "Inundație",
    aoi_geojson: boundary,
    event_layers: [
        ...pair("a", "2024-09-10", "current"),
        ...pair("b", "2024-09-14", "current"),
        ...pair("old", "2024-09-13", "older"),
    ],
};
test("event reports use one complete run, unique area and unique properties", async () => {
    const property = { id: "p", client_id: "c", longitude: 27.5, latitude: 45.5, location_verified: true };
    const s = await eventSummary(event, run, [property, property], async () => [boundary.coordinates]);
    assert.deepEqual(
        s.rows.map((r) => r.observation_id),
        ["a", "b"],
    );
    assert.equal(s.validHa, s.areaHa);
    assert.equal(s.wetHa, s.areaHa);
    assert.equal(s.parcels.length, 1);
    assert.equal(s.rows[1].change.gained, 0);
    const fontBytes = await readFile(new URL("../public/fonts/dossier.ttf", import.meta.url));
    for (const quality of [true, false]) {
        const bytes = await eventPdf({ event, run, summary: s, quality, fontBytes });
        const pdf = await PDFDocument.load(bytes);
        assert.equal(
            pdf.getTitle(),
            quality ? "Raport privind calitatea și fiabilitatea datelor" : "Raport general al evenimentului",
        );
        assert.ok(pdf.getPageCount() >= 2);
    }
});
test("failed data and technical errors are distinct from negative findings", async () => {
    const s = await eventSummary(event, run, null, async () => {
        throw Error("unavailable");
    });
    assert.ok(s.partial);
    assert.ok(s.rows.every((r) => r.unavailable));
    assert.equal(s.parcels, null);
    assert.match(displayError({ code: "23503" }), /arhiva/);
    assert.match(displayError(Error("Failed to fetch")), /Conexiunea/);
});

import { catalogResults, caseResults } from "../src/utils/registers.mjs";
test("catalog combines all filters, accent-insensitive search and stable ordering", () => {
    const row = {
        name: "Inundație",
        source: "S1",
        type: "GeoJSON",
        status: "Disponibil",
        date: "2024-09-10",
        run: "a",
    };
    const items = [
        { ...row, i: 4 },
        { ...row, i: 2 },
        { ...row, i: 3, run: "b" },
    ];
    const matched = catalogResults(items, { ...row, name: "INUNDATIE" }, "date");
    assert.deepEqual(
        matched.map((x) => x.i),
        [2, 4],
    );
    assert.equal(catalogResults(items, { source: "S2" }, "name").length, 0);
});
test("dossier date range, event, parcel and exposure combine before sorting", () => {
    const f = { id: "a", created_at: "2024-09-11" };
    const row = {
        f,
        client: "Șerban",
        event: "Pechea",
        property: "Lunca",
        date: f.created_at,
        exposure: "Date insuficiente",
    };
    const other = { ...row, f: { ...f, id: "b" }, exposure: "Potențial afectată" };
    assert.deepEqual(
        caseResults([row, other], {
            search: "serban",
            property: "Lunca",
            event: "Pechea",
            from: "2024-09-11",
            to: "2024-09-11",
            sort: "exposure",
        }).map((x) => x.id),
        ["b", "a"],
    );
    assert.equal(caseResults([row], { exposure: "Fără detecție" }).length, 0);
});

test("the event PDF paginates a portfolio of 200 properties and embeds a satellite preview",async()=>{
    const properties=Array.from({length:200},(_,i)=>({id:"parcela-"+i,client_id:"client-"+Math.floor(i/2),
        location_verified:true,longitude:27.5,latitude:45.5,name:"Proprietate "+i}));
    const s=await eventSummary(event,run,properties,async()=>[boundary.coordinates]);
    const fontBytes=await readFile(new URL("../public/fonts/dossier.ttf",import.meta.url));
    const bytes=await readFile(new URL("./fixtures/report-map.jpg",import.meta.url));
    const data=await eventPdf({event,run,summary:s,quality:false,fontBytes,images:[{p:{source:"sentinel2",layer_type:"true_colour",acquired_at:"2024-09-10"},img:{bytes}}]});
    const pdf=await PDFDocument.load(data);
    assert.ok(pdf.getPageCount()>10);
    assert.equal(s.parcels.length,200);
});
