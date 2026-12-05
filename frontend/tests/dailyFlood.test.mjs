import test from "node:test";
import assert from "node:assert/strict";
import {observationsOnDay,mergeDaily} from "../src/utils/dailyFlood.mjs";
import {assessProperty} from "../src/utils/propertyExposure.mjs";

const box=(x,y)=>[[[x,45],[y,45],[y,46],[x,46],[x,45]]];
const aoi={type:"Polygon",coordinates:box(20,30)};
const point=x=>({longitude:x,latitude:45.5,location_verified:true});
test("water is clipped to its own coverage before combining different acquisitions",()=>{
    const r=mergeDaily([{coverage:[box(20,24)],flood:[box(21,27)]},{coverage:[box(23,28)],flood:[]}],aoi);
    assert.equal(assessProperty(point(22),r.coverage,r.flood).status,"Potențial afectată");
    assert.equal(assessProperty(point(26),r.coverage,r.flood).status,"Fără detecție");
    assert.equal(assessProperty(point(29),r.coverage,r.flood).status,"Date insuficiente");
});
test("duplicate water and coverage count once, including large parcels",()=>{
    const a=()=>({coverage:[box(20,25)],flood:[box(22,24)]});
    const r=mergeDaily([a(),a()],aoi);
    const p={...point(20),boundary_geojson:aoi};
    const m=assessProperty(p,r.coverage,r.flood);
    assert.ok(Math.abs(m.wetHa/m.totalHa-.2)<1e-8);
    assert.ok(Math.abs(m.validHa/m.totalHa-.5)<1e-8);
    assert.deepEqual(mergeDaily([{coverage:[],flood:[box(20,30)]}],aoi).flood,[]);
});
test("UTC date, run and matched coverage determine which observations are eligible",()=>{
    const pair=(run,date)=>["valid_coverage","flood_extent"].map(t=>({source:"sentinel1",kind:"geojson",layer_type:t,status:"available",run_id:run,acquired_at:date,observation_id:"scene",storage_path:t}));
    const layers=[...pair("a","2024-09-14T01:00:00+03:00"),...pair("b","2024-09-13T21:00:00Z"),...pair("a","2024-09-15T10:00:00Z").slice(1)];
    assert.equal(observationsOnDay(layers,"2024-09-13","a").length,1);
    assert.equal(observationsOnDay(layers,"2024-09-14","a").length,0);
    assert.equal(observationsOnDay(layers,"2024-09-15","a").length,0);
});

test("S1 and S2 on the same UTC day contribute disjoint water, counting their overlap once",()=>{
    const r=mergeDaily([
        {source:"sentinel1",coverage:[box(20,25)],flood:[box(21,24)]},
        {source:"sentinel2",coverage:[box(22,28)],flood:[box(23,26)]},
        {source:"sentinel1",coverage:[box(27,30)],flood:[box(28,29)]}
    ],aoi);
    const m=assessProperty({...point(21),boundary_geojson:aoi},r.coverage,r.flood);
    assert.ok(Math.abs(r.wetHa/m.totalHa-.6)<1e-8);
    assert.equal(r.observations.length,3);
});
