import test from 'node:test';
import assert from 'node:assert/strict';
import {isSimpleMapItem, latestImageLayers, latestLayersByType} from '../src/utils/mapLayers.mjs';
import {layerLabel} from '../src/utils/sentinelLabels.js';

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

test('road layers use latest acquisition date and run creation date when acquisition is missing', () => {
 const rows = [
  {id:'segments-old', layer_type:'road_segments', acquired_at:'2024-01-01T00:00:00Z', run:{created_at:'2024-01-02T00:00:00Z'}},
  {id:'segments-new', layer_type:'road_segments', acquired_at:'2024-02-01T00:00:00Z', run:{created_at:'2024-02-02T00:00:00Z'}},
  {id:'affected-old', layer_type:'road_affected', acquired_at:null, run:{created_at:'2024-02-03T00:00:00Z'}},
  {id:'affected-new', layer_type:'road_affected', acquired_at:null, run:{created_at:'2024-02-04T00:00:00Z'}},
 ];
 assert.deepEqual(
  latestLayersByType(rows, ['road_segments', 'road_affected', 'road_nodata']).map(row => row.id),
  ['segments-new', 'affected-new']
 );
});

test('infrastructure layers remain toggleable in simple daily map mode', () => {
 assert.equal(isSimpleMapItem({id:'road-analysis:segments'}), true);
 assert.equal(isSimpleMapItem({id:'road-analysis:affected'}), true);
 assert.equal(isSimpleMapItem({id:'road-analysis:nodata'}), true);
 assert.equal(isSimpleMapItem({id:'roads', group:'infrastructure'}), true);
 assert.equal(isSimpleMapItem({id:'product:osm-buildings', group:'infrastructure'}), true);
 assert.equal(isSimpleMapItem({id:'product:flood'}), false);
});

test('indices, ESA reference and OSM exposure are grouped by their data', async () => {
    const { mapLayerGroup } = await import('../src/utils/mapLayers.mjs');
    assert.equal(mapLayerGroup({layer_type:'satellite_image',storage_path:'e/s2_during_mndwi.png'}), 'indices');
    assert.equal(mapLayerGroup({layer_type:'ndwi'}), 'indices');
    assert.equal(mapLayerGroup({layer_type:'satellite_image'}), 'images');
    assert.equal(mapLayerGroup({source:'osm_exposure',layer_type:'exposed_buildings'}), 'infrastructure');
    assert.equal(mapLayerGroup({layer_type:'ems_reference'}), 'reference');
    assert.equal(mapLayerGroup({layer_type:'valid_coverage'}), 'flood');
    assert.equal(mapLayerGroup({source:'water_depth',layer_type:'water_depth'}), 'depth');
    assert.equal(layerLabel({source:'water_depth',layer_type:'water_depth'}), 'Adâncimea apei (m)');
});

test('depth label shows the mask satellite and the UTC acquisition down to the second', () => {
    assert.equal(layerLabel({source:'water_depth', layer_type:'water_depth', mask_source:'sentinel2',
        acquired_at:'2024-09-16T12:17:44+03:00'}), 'Adâncimea apei (m) · Sentinel-2 · 2024-09-16 09:17:44 UTC');
});

test('daily flood selection includes radar and optical masks and honours exclusions', async () => {
    const {selectedFloodLayer} = await import('../src/utils/mapLayers.mjs');
    const radar = {source:'sentinel1', observation_id:'radar', layer_type:'flood_extent'};
    const optical = {source:'sentinel2', observation_id:'scene16__baseline', layer_type:'flood_extent'};
    const preview = {...optical, observation_id:'scene16', layer_type:'flood_mask'};
    const observations = [radar, optical];
    assert.ok(selectedFloodLayer(radar, observations, observations));
    assert.ok(selectedFloodLayer(preview, observations, observations));
    assert.equal(selectedFloodLayer(preview, observations, [radar]), false);
    assert.equal(selectedFloodLayer(radar, observations, []), false);
    assert.ok(selectedFloodLayer(preview, [], []));
    assert.equal(selectedFloodLayer({...preview,layer_type:'ndwi'}, [], []), false);
});

test('dated road exposure is limited to the UTC day displayed', async () => {
    const {dailyRoadLayers} = await import('../src/utils/mapLayers.mjs');
    const types = ['road_affected'];
    const layers = ['2024-09-14','2024-09-18'].map(day => ({acquired_at:day,layer_type:types[0]}));
    assert.deepEqual(dailyRoadLayers(layers, types, '2024-09-14'), [layers[0]]);
    assert.deepEqual(dailyRoadLayers(layers, types, '2024-09-16'), []);
    assert.deepEqual(dailyRoadLayers(layers, types, 'all'), [layers[1]]);
});

test('search follows the displayed water when an observation is excluded', async () => {
    const {dailySearchExposure} = await import('../src/utils/propertyExposure.mjs');
    const property = {location_verified:true, longitude:27.5, latitude:45.5};
    const coverage = [[[[27,45],[28,45],[28,46],[27,46],[27,45]]]];
    const selected = {observations:[{},{}], coverage, flood:coverage};
    assert.equal(dailySearchExposure(property, selected).status, 'affected');
    assert.equal(dailySearchExposure(property, {...selected, observations:[{}], flood:[]}).status, 'not_affected');
    assert.equal(dailySearchExposure(property, null).status, 'no_data');
});
