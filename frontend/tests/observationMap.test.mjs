import test from "node:test";
import assert from "node:assert/strict";
import {utcDay, naturalColour, sortLayers, emsReferences} from "../src/utils/observationMap.mjs";
test("Dates follow UTC and RGB excludes water indices", () => {
    assert.equal(utcDay("2024-09-16T01:00:00+03:00"),"2024-09-15");
    assert.equal(utcDay("2024-09-16 09:00:00"),"2024-09-16");
    assert.equal(naturalColour({source:"Sentinel-2",storage_path:"a/true_colour.png"}),true);
    assert.equal(naturalColour({source:"sentinel2",storage_path:"a/mndwi.png"}),false);
});
test("Flood extent precedes valid coverage and diagnostic flags", () => {
    assert.deepEqual(sortLayers(["quality_flags","valid_coverage","flood_extent"].map(type=>({type,name:type}))).map(r=>r.type),
        ["flood_extent","valid_coverage","quality_flags"]);
});
test("Only matching EMS references are appended, without duplicating published dates", () => {
    const event={started_at:"2024-09-13",ended_at:"2024-09-16",aoi_geojson:{type:"Polygon",coordinates:[[[27.75,45.60],[27.78,45.60],[27.78,45.65],[27.75,45.60]]]}};
    const published=[{id:"saved",acquired_at:"2024-09-15"}];
    assert.deepEqual(emsReferences(event,published).map(r=>utcDay(r.acquired_at)),["2024-09-15","2024-09-14"]);
    assert.deepEqual(emsReferences({...event,started_at:"2020-06-24",ended_at:"2020-06-27"},[]),[]);
});
