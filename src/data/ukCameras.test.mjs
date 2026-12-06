import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  PACK_FIELDS,
  UK_BOX,
  cameraTotals,
  decodePack,
  elementsFromOverpass,
  encodePack,
  guardMessage,
  keepUkRows,
  nodeQuery,
  rowFromNode,
  splitBox,
} from './ukCameras.js';

// Fixtures recorded 2026-12-04 from maps.mail.ru Overpass with nodeQuery's text
// (saved beside each as *.query.txt).
// Bristol (51.38,-2.75,51.54,-2.45): 58 nodes = 8 ALPR + 50 speed, none both.
// Dublin (53.30,-6.35,53.40,-6.20): 5 speed nodes, 0 ALPR.
// error-504.html is the real maps.mail.ru body; it covers the HTML-body path (two attempts
// to capture a real JSON remark body also returned 504, so none is committed).
const BRISTOL_ALPR_COUNT = 8;
const BRISTOL_SPEED_COUNT = 50;
const BRISTOL_BOX = { south: 51.38, west: -2.75, north: 51.54, east: -2.45 };
const FIXTURES = new URL('./fixtures/uk-cameras/', import.meta.url);
const readFixture = (name) => readFileSync(new URL(name, FIXTURES), 'utf8');

const bristolText = readFixture('bristol-nodes.json');
const bristol = elementsFromOverpass(200, bristolText);
const dublin = elementsFromOverpass(200, readFixture('dublin-nodes.json'));
const bristolRows = bristol.elements.map(rowFromNode).filter(Boolean);
const dublinRows = dublin.elements.map(rowFromNode).filter(Boolean);
const countries = JSON.parse(
  readFileSync(
    new URL('./local_data/natural_earth/countries.json', import.meta.url),
    'utf8',
  ),
);

test('rowFromNode maps Bristol fixture nodes', () => {
  assert.equal(bristolRows.length, bristol.elements.length);
  assert.equal(
    bristolRows.filter((row) => row.kinds.includes('alpr')).length,
    BRISTOL_ALPR_COUNT,
  );
  assert.equal(
    bristolRows.filter((row) => row.kinds.includes('speed_fixed')).length,
    BRISTOL_SPEED_COUNT,
  );
  for (const row of bristolRows) {
    assert.ok(Number.isFinite(row.lon) && Number.isFinite(row.lat));
    assert.ok(row.kinds.length > 0);
  }
});

test('a node tagged ALPR and speed_camera keeps both kinds', () => {
  // No real Bristol node carries both, so add highway to a copy of a real ALPR node's tags.
  const alprNode = bristol.elements.find(
    (node) => node.tags['surveillance:type'],
  );
  const row = rowFromNode({
    ...alprNode,
    tags: { ...alprNode.tags, highway: 'speed_camera' },
  });
  assert.deepEqual(row.kinds, ['alpr', 'speed_fixed']);
  assert.equal(row.lon, alprNode.lon);
});

test('elementsFromOverpass rejects error bodies', () => {
  assert.throws(() => elementsFromOverpass(200, readFixture('error-504.html')));
  assert.throws(() => elementsFromOverpass(504, bristolText));
  assert.ok(bristol.elements.length > 0);
  assert.match(bristol.osmBase, /^\d{4}-\d\d-\d\dT/);
});

test('elementsFromOverpass fails closed on a non-timestamp osmBase', () => {
  const tampered = JSON.parse(bristolText);
  tampered.osm3s.timestamp_osm_base = '<script>alert(1)</script>';
  assert.throws(
    () => elementsFromOverpass(200, JSON.stringify(tampered)),
    /osm_base/,
  );
});

test('elementsFromOverpass rejects an osmBase wrapped in an array', () => {
  const tampered = JSON.parse(bristolText);
  tampered.osm3s.timestamp_osm_base = [bristol.osmBase];
  assert.throws(
    () => elementsFromOverpass(200, JSON.stringify(tampered)),
    /osm_base/,
  );
});

test('nodeQuery reproduces the query text the fixtures were recorded with', () => {
  assert.equal(nodeQuery(BRISTOL_BOX), readFixture('bristol-nodes.query.txt'));
});

test('keepUkRows drops Irish cameras', () => {
  assert.ok(dublinRows.length > 0);
  assert.deepEqual(keepUkRows(dublinRows, countries), []);
  assert.deepEqual(keepUkRows(bristolRows, countries), bristolRows);
});

test('splitBox covers the UK box without gaps', () => {
  const tiles = splitBox(UK_BOX, 2, 3);
  assert.equal(tiles.length, 6);
  assert.equal(Math.min(...tiles.map((tile) => tile.south)), UK_BOX.south);
  assert.equal(Math.max(...tiles.map((tile) => tile.north)), UK_BOX.north);
  assert.equal(Math.min(...tiles.map((tile) => tile.west)), UK_BOX.west);
  assert.equal(Math.max(...tiles.map((tile) => tile.east)), UK_BOX.east);
  // Neighbours share an edge exactly: every interior edge is some tile's opposite edge.
  const [first, second, third, fourth] = tiles;
  assert.equal(first.east, second.west);
  assert.equal(second.east, third.west);
  assert.equal(first.north, fourth.south);
});

test('rows from overlapping tiles dedupe by osmId', () => {
  const byOsmId = new Map();
  for (const element of [...bristol.elements, ...bristol.elements]) {
    const row = rowFromNode(element);
    if (row) byOsmId.set(row.osmId, row);
  }
  assert.equal(byOsmId.size, bristolRows.length);
});

test('guardMessage', () => {
  const old = { alpr: 100, speed: 100 };
  assert.equal(guardMessage({ alpr: 1, speed: 1 }, null), null);
  assert.equal(guardMessage(old, old), null);
  assert.match(guardMessage({ alpr: 79, speed: 100 }, old), /alpr/);
  assert.deepEqual(cameraTotals(bristolRows), {
    alpr: BRISTOL_ALPR_COUNT,
    speed: BRISTOL_SPEED_COUNT,
  });
});

test('encodePack round-trips', () => {
  const pack = encodePack(bristolRows, {
    osmBase: bristol.osmBase,
    generatedAt: '2026-12-04T18:30:00Z',
    missingKinds: [],
  });
  assert.deepEqual(pack.fields, PACK_FIELDS);
  assert.deepEqual(decodePack(pack), bristolRows);
});
