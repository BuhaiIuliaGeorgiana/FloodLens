import test from "node:test";
import assert from "node:assert/strict";
import {assessProperty} from "../src/utils/propertyExposure.mjs";
import {choiceReason, defaultCandidate, limitations, sceneLabel, sceneText, mapView, metersPerPx, missingData, pickImagery, printedScale, project, scaleBar} from "../src/utils/caseReport/data.mjs";

const box = (west, east, south = 45.5, north = 45.51) => [[[west,south],[east,south],[east,north],[west,north],[west,south]]];
const parcel = {location_verified:true, latitude:45.505, longitude:27.105, boundary_geojson:{type:"Polygon",coordinates:box(27.1,27.11)}};
const pair = (key, acquired_at, extra = {}) => ({key, acquired_at, source:"sentinel1", observation_id:key, run_id:"run", ...extra});
const candidate = (key, acquired_at, flood) => {
    const coverage = [box(27,28,45,46)];
    return {pair:pair(key, acquired_at), coverage, flood, result:assessProperty(parcel, coverage, flood)};
};

test("Default observation is the one with the most water on the property, not the latest", () => {
    const dry = candidate("dry", "2024-09-20T04:00:00Z", []);
    const small = candidate("small", "2024-09-14T04:00:00Z", [box(27.1,27.102)]);
    const large = candidate("large", "2024-09-15T04:00:00Z", [box(27.1,27.106)]);
    assert.equal(defaultCandidate([dry, small, large]).pair.key, "large");
});

test("Without water anywhere the best-covered, then latest observation wins", () => {
    const partial = {pair:pair("partial","2024-09-20T04:00:00Z"), result:assessProperty(parcel,[box(27.1,27.105)],[])};
    const full = candidate("full", "2024-09-14T04:00:00Z", []);
    const later = candidate("later", "2024-09-16T04:00:00Z", []);
    assert.equal(defaultCandidate([partial, full, later]).pair.key, "later");
    assert.equal(defaultCandidate([]), null);
});

test("Both maps share one view, so the parcel sits in the same pixels at the same scale", () => {
    const view = mapView(parcel, {width:1545, height:870});
    const [x0, y0] = project(view, [27.1, 45.51]);
    const [x1, y1] = project(view, [27.11, 45.5]);
    assert.ok(x0 > 0 && y0 > 0 && x1 < 1545 && y1 < 870, "parcel fits inside the map");
    assert.ok(Math.abs((x0 + x1) / 2 - 1545 / 2) < 1 && Math.abs((y0 + y1) / 2 - 870 / 2) < 2, "parcel is centred");
    const bar = scaleBar(view, 400);
    assert.ok(bar.px <= 400 && bar.px > 400 / 5);
    assert.ok([1, 2, 5].includes(bar.meters / 10 ** Math.floor(Math.log10(bar.meters))));
    const scale = printedScale(view, 515);
    const expected = metersPerPx(view) * 1545 / (515 * 25.4 / 72) * 1000;
    assert.ok(Math.abs(scale - expected) / expected < 0.05);
});

test("A point property gets a minimum map span", () => {
    const view = mapView({location_verified:true, latitude:45.5, longitude:27.1}, {width:1000, height:500, minSpan:300});
    assert.ok(metersPerPx(view) * 500 >= 299);
});

test("Missing data lists every absent input explicitly", () => {
    const point = {location_verified:true, latitude:45.5, longitude:27.1};
    const items = missingData({property:point, candidate:null, imagery:{before:null, during:null, beforeScene:null}});
    assert.equal(items.length, 3);
    assert.match(items[0], /nu are contur/);
    assert.match(items[1], /Nu există nicio observație/);
    assert.match(items[2], /dinaintea evenimentului/);

    const partial = {pair:pair("p","2024-09-15T04:00:00Z"), result:assessProperty(parcel,[box(27.1,27.105)],[])};
    const scene = {id:"S2A_X", date_utc:"2024-09-01T09:30:00Z", cloud_cover_pct:12.4};
    const listed = missingData({property:parcel, candidate:partial, imagery:{before:null, during:null, beforeScene:scene}});
    assert.match(listed[0], /referință: Sentinel-1 · 2024-09-01 09:30 UTC · nori 12%/);
    assert.match(listed[1], /din timpul evenimentului/);
    assert.match(listed[2], /nu au acoperire validă/);

    const complete = candidate("ok", "2024-09-15T04:00:00Z", []);
    assert.deepEqual(missingData({property:parcel, candidate:complete, imagery:{before:{}, during:{}}}), []);
    assert.match(missingData({property:{...parcel, location_verified:false}, candidate:complete, imagery:{before:{}, during:{}}})[0], /nu este confirmată/);
});

test("Area figures add up and limitations mention the time gap", () => {
    const partial = assessProperty(parcel, [box(27.1,27.104)], [box(27.1,27.102)]);
    assert.ok(Math.abs(partial.validHa + partial.unknownHa - partial.totalHa) < 1e-9);
    assert.ok(partial.wetHa <= partial.validHa);
    const items = limitations({event:{started_at:"2024-09-13T00:00:00Z"}, property:parcel, candidate:{pair:pair("x","2024-09-15T04:00:00Z"), result:partial}});
    assert.ok(items.some(item => /52 de ore \(aproximativ 2 zile\) după/.test(item)));
    assert.ok(items.some(item => /Sentinel-1/.test(item)));
});

test("Imagery: Sentinel-1 uses its own radar image, Sentinel-2 the natural-colour product of the during scene", () => {
    const radar = {id:"r", layer_type:"satellite_image", status:"available", storage_path:"a.png", bounds:[27,45,28,46], run_id:"run", observation_id:"s1obs", period:"during", source:"sentinel1"};
    const before = {...radar, id:"b", observation_id:null, period:"before", acquired_at:"2024-09-01T00:00:00Z"};
    const product = {layer_type:"true_colour", observation_id:"S2_DURING", preview_path:"p.png", bounds:[27,45,28,46], source:"sentinel2"};
    const event = {event_layers:[radar, before], pipeline_runs:[{id:"run", sentinel_products:[product],
        source_details:{sentinel2:{scenes:{before:{id:"S2_BEFORE"}, during:{id:"S2_DURING"}}}, sentinel1:{observations:[{observation_id:"s1obs", baseline_scene_ids:["B1"]}]}}}]};
    const s1 = pickImagery(event, pair("s1obs", "2024-09-15T00:00:00Z"));
    assert.equal(s1.during.id, "r");
    assert.equal(s1.before.id, "b");
    assert.deepEqual(s1.beforeScene.ids, ["B1"]);
    const s2 = pickImagery(event, pair("S2_DURING__S2_BEFORE", "2024-09-15T00:00:00Z", {source:"sentinel2"}));
    assert.equal(s2.during.storage_path, "p.png");
    assert.equal(s2.during.privateProduct, true);
    assert.equal(s2.beforeScene.id, "S2_BEFORE");
});

test("Scene IDs are shortened to mission and acquisition time", () => {
    assert.equal(sceneLabel("COPERNICUS/S1_GRD/S1A_IW_GRDH_1SDV_20240922T160116_20240922T160141_055780_06D090_2DA7"), "S1A 2024-09-22 16:01 UTC");
    assert.equal(sceneLabel("20240921T090559_20240921T091053_T35TNL"), "2024-09-21 09:05 UTC");
    assert.equal(sceneLabel("odd-id"), "odd-id");
    const text = sceneText({ids:["COPERNICUS/S1_GRD/S1A_IW_GRDH_1SDV_20240805T160115_X","COPERNICUS/S1_GRD/S1A_IW_GRDH_1SDV_20240910T160115_Y"]}, "sentinel1");
    assert.equal(text, "Sentinel-1 · 2 scene, S1A 2024-08-05 16:01 UTC – S1A 2024-09-10 16:01 UTC");
    assert.equal(sceneText({id:"S2X", date_utc:"2024-09-21T09:17:00Z", cloud_cover_pct:4.6}, "sentinel2"), "Sentinel-2 · 2024-09-21 09:17 UTC · nori 5%");
});

test("The default-choice reason never claims water that was not detected", () => {
    assert.match(choiceReason({isDefault:true, result:{status:"Fără detecție"}}), /nicio observație nu a detectat apă/);
    assert.match(choiceReason({isDefault:true, result:{status:"Potențial afectată"}}), /cea mai multă apă/);
    assert.equal(choiceReason({isDefault:false, result:{status:"Potențial afectată"}}), "aleasă manual");
});

test("S2 report uses only the selected acquisition for imagery and captions", () => {
    const chosen = pair("scene16__baseline", "2024-09-16T09:00:00Z", {source:"sentinel2"});
    const other = {layer_type:"satellite_image", source:"sentinel2", period:"during", run_id:"run",
        status:"available", storage_path:"18.png", bounds:[27,45,28,46],
        observation_id:"scene18", acquired_at:"2024-09-18T09:00:00Z"};
    const event = {event_layers:[other], pipeline_runs:[{id:"run", source_details:{sentinel2:{
        scenes:{during:{id:"scene18"}, before:{id:"another-baseline"}}
    }}}]};
    const missing = pickImagery(event, chosen);
    assert.equal(missing.during, null);
    assert.equal(missing.duringScene.id, "scene16");
    assert.equal(missing.beforeScene.id, "baseline");
    event.event_layers.push({...other, observation_id:null, acquired_at:null});
    assert.equal(pickImagery(event, chosen).during, null);
    const exact = {...other, observation_id:"scene16", acquired_at:chosen.acquired_at, storage_path:"16.png"};
    event.event_layers.push(exact);
    assert.equal(pickImagery(event, chosen).during, exact);
});
