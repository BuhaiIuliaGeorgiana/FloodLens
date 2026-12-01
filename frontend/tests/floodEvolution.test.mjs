import test from 'node:test';
import assert from 'node:assert/strict';
import {canCompare, evolutionObservations, geometryWarning} from '../src/utils/floodEvolution.mjs';

const layer = (observation_id, acquired_at, layer_type, extra = {}) => ({
 id: `${observation_id}-${layer_type}-${extra.run_id ?? 'r1'}`, observation_id, acquired_at, layer_type,
 source: 'sentinel1', run_id: 'r1', status: 'available', storage_path: `p/${observation_id}/${layer_type}`, ...extra,
});
const full = (id, date, extra) => ['flood_extent', 'valid_coverage', 'flood_mask'].map(type => layer(id, date, type, extra));

test('observations are sorted by date and need extent plus coverage', () => {
 const rows = evolutionObservations([
  ...full('b', '2024-09-17T04:00:00Z'), ...full('a', '2024-09-14T04:00:00Z'),
  layer('c', '2024-09-20T04:00:00Z', 'flood_extent'),
  layer('d', '2024-09-21T04:00:00Z', 'flood_extent', {status: 'unavailable'}),
 ]);
 assert.deepEqual(rows.map(row => row.observation_id), ['a', 'b']);
 assert.ok(rows.every(row => row.comparable));
});

test('observation without mask is shown but cannot be compared', () => {
 const [first, second] = evolutionObservations([
  ...full('a', '2024-09-14T04:00:00Z'),
  layer('b', '2024-09-17T04:00:00Z', 'flood_extent'), layer('b', '2024-09-17T04:00:00Z', 'valid_coverage'),
 ]);
 assert.equal(second.comparable, false);
 assert.equal(canCompare(first, second), false);
});

test('only different observations from the same source are compared', () => {
 const rows = evolutionObservations([
  ...full('a', '2024-09-14T04:00:00Z'), ...full('b', '2024-09-17T04:00:00Z'),
  ...full('s2', '2024-09-18T09:00:00Z', {source: 'sentinel2'}),
 ]);
 const byKey = id => rows.filter(row => row.observation_id === id);
 assert.equal(canCompare(byKey('a')[0], byKey('b')[0]), true);
 assert.equal(canCompare(byKey('a')[0], byKey('a')[0]), false);
 assert.equal(canCompare(byKey('b')[0], byKey('s2')[0]), false);
});

test('an observation processed in several runs is kept once, from the latest run', () => {
 const rows = evolutionObservations([
  ...full('a', '2024-09-14T04:00:00Z', {run_id: 'new', run: {created_at: '2026-11-30T20:00:00+00:00'}}),
  ...full('a', '2024-09-14T04:00:00Z', {run_id: 'old', run: {created_at: '2026-11-30T19:00:00+00:00'}}),
  ...full('b', '2024-09-17T04:00:00Z', {run_id: 'old', run: {created_at: '2026-11-30T19:00:00+00:00'}}),
 ]);
 assert.deepEqual(rows.map(row => [row.observation_id, row.run_id]), [['a', 'new'], ['b', 'old']]);
});

test('a duplicated layer makes the observation ambiguous', () => {
 const rows = evolutionObservations([
  ...full('a', '2024-09-14T04:00:00Z'), layer('a', '2024-09-14T04:00:00Z', 'flood_mask', {id: 'extra'}),
 ]);
 assert.equal(rows[0].comparable, false);
});

test('geometry warning depends on orbit direction and track', () => {
 const morning = {relative_orbit: 109, direction: 'DESCENDING'};
 const track = {relative_orbit: 36, direction: 'DESCENDING'};
 const evening = {relative_orbit: 58, direction: 'ASCENDING'};
 assert.equal(geometryWarning({first: morning, second: morning, same_direction: true, same_track: true}), null);
 assert.match(geometryWarning({first: morning, second: track, same_direction: true, same_track: false}), /orbite relative diferite/);
 assert.match(geometryWarning({first: morning, second: evening, same_direction: false, same_track: false}), /direcții de orbită diferite.*descendentă.*ascendentă/);
 assert.match(geometryWarning({first: {}, second: morning, same_direction: null, same_track: null}), /nu este cunoscută/);
});
