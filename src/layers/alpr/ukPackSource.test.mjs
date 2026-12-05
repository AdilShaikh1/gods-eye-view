import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodePack } from '../../data/ukCameras.js';
import { createAlprTileSource } from './source.js';
import { validateAlprSnapshot } from './records.js';
import {
  createUkPackAlprSource,
  createUkAugmentedAlprSource,
} from './ukPackSource.js';

const PACK_URL = new URL(
  '../../data/local_data/uk_cameras/uk_cameras.json',
  import.meta.url,
);
const pack = JSON.parse(readFileSync(PACK_URL, 'utf8'));
const PACK_DATE = pack.osmBase.slice(0, 10);
const BRISTOL = { south: 51.4, west: -2.7, north: 51.5, east: -2.5 };
const SEA_WEST_OF_IRELAND = { south: 53, west: -12, north: 53.1, east: -11.9 };
const AUSTIN = { south: 30.2, north: 30.35, west: -97.85, east: -97.65 };

const alprRowsIn = (box) =>
  decodePack(pack).filter(
    (row) =>
      row.kinds.includes('alpr') &&
      row.lat >= box.south &&
      row.lat <= box.north &&
      row.lon >= box.west &&
      row.lon <= box.east,
  );

// Views east of -50 degrees never reach the network, so a throwing fetch proves it.
const offlineTileSource = () =>
  createAlprTileSource({
    tileFetchImpl: () => assert.fail('no tile fetch expected for UK views'),
  });

test("Bristol box returns the pack's Bristol ALPR cameras", async () => {
  const expected = alprRowsIn(BRISTOL);
  assert.ok(expected.length > 0, 'the real pack has Bristol ALPR cameras');
  const tileSource = offlineTileSource();
  const source = createUkAugmentedAlprSource(
    tileSource,
    createUkPackAlprSource(),
  );
  const snapshot = await source.fetch(BRISTOL);
  assert.equal(snapshot.records.length, expected.length);
  assert.equal(snapshot.noCoverage, false);
  validateAlprSnapshot(snapshot);
  assert.equal(source.label, tileSource.label);
});

test('a UK box with no ALPR still reports no coverage', async () => {
  const source = createUkAugmentedAlprSource(
    offlineTileSource(),
    createUkPackAlprSource(),
  );
  const snapshot = await source.fetch(SEA_WEST_OF_IRELAND);
  assert.equal(snapshot.noCoverage, true);
  assert.deepEqual(snapshot.records, []);
});

test('an unreadable pack leaves the tile source unchanged', async () => {
  const tileSource = offlineTileSource();
  const source = createUkAugmentedAlprSource(
    tileSource,
    createUkPackAlprSource({
      loadPack: () => Promise.reject(new Error('pack missing')),
    }),
  );
  assert.deepEqual(
    await source.fetch(BRISTOL),
    await tileSource.fetch(BRISTOL),
  );
});

test('US boxes are unchanged', async () => {
  const fixture = readFileSync(
    new URL(
      '../../data/fixtures/osm-alpr-austin-11-467-843.pbf',
      import.meta.url,
    ),
  );
  const tileJson = (country) => ({
    tiles: [
      `https://tiles.dontgetflocked.com/cameras-${country}-hourly/{z}/{x}/{y}.mvt`,
    ],
    bounds: country === 'ca' ? [-124, 42, -63, 54] : [-160, 17, -64, 59],
  });
  const recordedTileSource = () =>
    createAlprTileSource({
      tileFetchImpl: async (url) =>
        url.endsWith('.json')
          ? Response.json(tileJson(url.includes('-ca-') ? 'ca' : 'us'))
          : new Response(fixture),
    });
  const plain = await recordedTileSource().fetch(AUSTIN);
  const combined = await createUkAugmentedAlprSource(
    recordedTileSource(),
    createUkPackAlprSource(),
  ).fetch(AUSTIN);
  assert.ok(plain.records.length > 0);
  assert.deepEqual(combined.records, plain.records);
});

test('records carry the pack date', async () => {
  const records = await createUkPackAlprSource().recordsIn(BRISTOL);
  assert.ok(records.length > 0);
  for (const record of records) {
    assert.equal(record.packDate, PACK_DATE);
    assert.match(record.id, /^alpr:\d+$/);
  }
});

test('a failed pack load is retried once, then memoised', async () => {
  let calls = 0;
  const source = createUkPackAlprSource({
    loadPack: async () => {
      calls++;
      if (calls === 1) throw new Error('first load fails');
      return pack;
    },
  });
  await assert.rejects(source.recordsIn(BRISTOL), /first load fails/);
  const records = await source.recordsIn(BRISTOL);
  assert.equal(records.length, alprRowsIn(BRISTOL).length);
  await source.recordsIn(BRISTOL);
  assert.equal(calls, 2);
});
