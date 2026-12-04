import test from "node:test";
import assert from "node:assert/strict";
import {assessProperty} from "../src/utils/propertyExposure.mjs";

const box = (west, east) => [[[west,45],[east,45],[east,46],[west,46],[west,45]]];
const point = {location_verified: true, latitude:45.5, longitude:27.1};
const parcel = {...point, boundary_geojson:{type:"Polygon",coordinates:box(27,28)}};

test("Flood inside a parcel counts even if its address is outside valid coverage", () => {
    const coverage = [box(27.5,28)];
    const flood = [box(27.75,28),box(27.75,28)];
    const result = assessProperty(parcel,coverage,flood);
    assert.equal(result.status,"Potențial afectată");
    assert.ok(Math.abs(result.wetHa/result.totalHa - .25) < 1e-8);
    assert.ok(Math.abs(result.unknownHa/result.totalHa - .5) < 1e-8);
    assert.equal(assessProperty(point,coverage,flood).status,"Date insuficiente");
});
test("Missing coverage, external water, holes and boundary contact", () => {
    assert.equal(assessProperty(parcel,[],[box(27,28)]).wetHa,0);
    assert.equal(assessProperty(parcel,[box(27,27.5)],[box(27.5,28)]).status,"Date insuficiente");
    assert.equal(assessProperty(parcel,[box(27,28)],[box(28,29)]).status,"Fără detecție");
    const hole = [[27.2,45.2],[27.2,45.8],[27.8,45.8],[27.8,45.2],[27.2,45.2]];
    const withHole = {...parcel,boundary_geojson:{type:"Polygon",coordinates:[...box(27,28),hole]}};
    assert.equal(assessProperty(withHole,[box(27,28)],[[hole]]).wetHa,0);
});
test("A point needs manual confirmation, then the original point rules apply", () => {
    assert.equal(assessProperty({...point,location_verified:false},[],[]).status,"Localizare de verificat");
    assert.equal(assessProperty(point,[box(27,28)],[]).status,"Fără detecție");
    assert.equal(assessProperty(point,[box(27,28)],[box(27,27.2)]).status,"Potențial afectată");
});
