import test from 'node:test';
import assert from 'node:assert/strict';
import {imageLabel, latestImageLayers} from '../src/utils/mapLayers.mjs';

const radar = (run, created_at) => ({id: `${run}-vv`, source: 'sentinel1', layer_type: 'satellite_image', period: 'during',
 observation_id: 's1_A_1', acquired_at: '2024-09-14T04:21:50+00:00', storage_path: `e/sentinel1/2024-09-14/s1_A_1/${run}/radar_vv.png`,
 run: {created_at}});

test('each preview is kept once, from the latest run', () => {
 const rows = latestImageLayers([radar('a', '2026-11-30T18:51:00Z'), radar('c', '2026-11-30T19:40:00Z'), radar('b', '2026-11-30T19:05:00Z'),
  {id: 'manual', source: 'Sentinel-1', layer_type: 'satellite_image', period: 'before', acquired_at: '2024-09-10T16:01:15+00:00', storage_path: 'p/x_vv.png', run: null}]);
 assert.deepEqual(rows.map(row => row.id).sort(), ['c-vv', 'manual']);
});

test('different images of the same source and date stay separate', () => {
 const s2 = file => ({id: file, source: 'sentinel2', layer_type: 'satellite_image', period: 'during', storage_path: `e/sentinel2/unknown/${file}`});
 assert.equal(latestImageLayers([s2('true_colour.png'), s2('flood_mask.png')]).length, 2);
});

test('labels say what the image shows and skip a missing date', () => {
 const date = () => '14.09.2024';
 assert.equal(imageLabel(radar('a'), date), 'sentinel1 — radar VV — during — 14.09.2024');
 assert.equal(imageLabel({source: 'sentinel2', period: 'during', storage_path: 'e/s2/true_colour.png'}, date), 'sentinel2 — culori reale — during');
 assert.equal(imageLabel({source: 'Sentinel-2', period: 'before', acquired_at: 'x', storage_path: 'p/s2_before_mndwi.png'}, date), 'Sentinel-2 — MNDWI — before — 14.09.2024');
});
