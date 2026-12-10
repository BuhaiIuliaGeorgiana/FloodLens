import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {PDFDocument} from "pdf-lib";
import {makeDossier} from "../src/utils/propertyDossier.mjs";
import {recoverChunk} from "../src/utils/chunkRecovery.mjs";
import {opticalScenes, commonView} from "../src/utils/opticalScenes.mjs";
import {polygonsOf, dailySearchExposure} from "../src/utils/propertyExposure.mjs";

test("a repeated stale module error can reload once during recovery", () => {
    const values = new Map(), storage = {getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)};
    let calls = 0;
    const retry = msg => recoverChunk(Error(msg), storage, ()=>calls++, 1000);
    assert.equal(retry("Failed to fetch dynamically imported module"),true);
    assert.equal(retry("Failed to fetch dynamically imported module"),false);
    assert.equal(retry("Geometry failed"),false);
    assert.equal(calls,1);
});

test("optical products stay with their acquisition, including missing water previews", () => {
    const product = {source:"sentinel2", privateProduct:true, observation_id:"A", acquired_at:"2024-09-10T00:00:00Z",bounds:[27,45,28,46]};
    const scenes = opticalScenes([{...product,layer_type:"true_colour",preview_path:"a.png"},
        {...product,observation_id:"B", layer_type:"mndwi", preview_path:"b.png",water_preview_path:"bw.png"}],[]);
    assert.equal(scenes.length,2);
    assert.equal(scenes[0].water,undefined);
    assert.equal(scenes[1].water.overlay,"bw.png");
    assert.ok(commonView([scenes[0].rgb,scenes[1].index]));
    assert.equal(commonView([scenes[0].rgb,{...scenes[1].index,x:80}]),null);
});

test("invalid rings fail explicitly and a skipped observation prevents a negative verdict", () => {
    const features = ring => ({type:"FeatureCollection",features:[{geometry:{type:"Polygon",coordinates:[ring]}}]});
    assert.throws(()=>polygonsOf(features([[0,0],[1,1],[2,2]])));
    const coverage = polygonsOf(features([[0,0],[0,2],[0,2],[2,2],[2,0]]));
    const point = {latitude:1,longitude:1,location_verified:true};
    const daily = {coverage,flood:[],observations:[{}],skipped:[{}]};
    assert.equal(dailySearchExposure(point,daily).status,"no_data");
    assert.equal(dailySearchExposure(point,{...daily,flood:coverage}).status,"affected");
});

test("property PDF embeds the Romanian font and can be reopened", async () => {
    const fontBytes = await readFile(new URL("../public/fonts/dossier.ttf",import.meta.url));
    const bytes = await makeDossier({event:{title:"Verificare"},row:{name:"Parcelă",status:"Date insuficiente",reason:"Acoperire incompletă."},
        observation:{source:"sentinel1",acquired_at:"2024-09-10",observation_id:"S1"},fontBytes});
    const pdf = await PDFDocument.load(bytes);
    assert.match(pdf.getTitle(),/Fișă de expunere/);
    assert.ok(pdf.getPageCount() >= 1);
});

test("case report can be reopened with both map images, a field note and a photo", async () => {
    const {makeCaseReport} = await import("../src/utils/caseReport/pdf.mjs");
    const fontBytes = await readFile(new URL("../public/fonts/dossier.ttf", import.meta.url));
    const bytes = await readFile(new URL("./fixtures/report-map.jpg", import.meta.url));
    const map = {bytes,caption:"Imagine de test",source:"Achiziție de test"};
    const report = await makeCaseReport({caseId:"12345678",fontBytes,event:{title:"Eveniment"},property:{name:"Parcelă"},
        candidates:[],missing:["Fără observație comparabilă"],maps:{before:map,during:map,scale:10000},
        limitations:["Acoperire parțială"],notes:[{body:"Verificare pe teren"}],photos:[{bytes}]});
    const pdf = await PDFDocument.load(report);
    assert.ok(pdf.getPageCount() >= 2);
    assert.equal(pdf.getTitle(),"FloodLens · Raport dosar 12345678");
});
