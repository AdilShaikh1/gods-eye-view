#!/usr/bin/env node
/**
 * Build the committed UK camera pack (ALPR plus fixed speed cameras) from
 * OpenStreetMap through Overpass.
 *
 *   src/data/local_data/uk_cameras/uk_cameras.json  the pack
 *   src/data/local_data/uk_cameras/README.md        provenance and limits
 *
 * Usage:
 *   node scripts/build-uk-cameras.mjs [--force] [--fresh] [--dry-run]
 *
 *   --fresh    ignore cached tiles
 *   --dry-run  fetch and print totals, write no pack or README (fetched tiles still go to the cache)
 *   --force    write even when a total fell more than 20% against the old pack
 *
 * Env: UK_CAMERAS_OVERPASS = comma-separated Overpass interpreter URLs
 * (default: maps.mail.ru). Overpass is a volunteer service, so tiles are
 * fetched one at a time with a pause between them. Any tile that never
 * answers cleanly fails the whole build and no pack or README is written. The raw body
 * of every failed answer is kept under .cache/uk-cameras/errors/. Each good
 * tile is cached under .cache/uk-cameras/tiles/ for 24 h, so a failed build
 * resumes where it stopped; --fresh ignores the cache.
 */

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { OVERPASS_USER_AGENT } from '../server/providers/overpass/constants.js';
import {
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
} from '../src/data/ukCameras.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACK_DIR = path.join(ROOT, 'src/data/local_data/uk_cameras');
const PACK_FILE = path.join(PACK_DIR, 'uk_cameras.json');
const README_FILE = path.join(PACK_DIR, 'README.md');
const COUNTRIES_FILE = path.join(
  ROOT,
  'src/data/local_data/natural_earth/countries.json',
);
// .cache/ is gitignored for everyone, so a resumable build leaves nothing to commit.
const CACHE_DIR = path.join(ROOT, '.cache/uk-cameras');
const TILE_CACHE_DIR = path.join(CACHE_DIR, 'tiles');
const ERROR_DIR = path.join(CACHE_DIR, 'errors');
const TILE_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const DEFAULT_ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const TILE_ROWS = 4;
const TILE_COLS = 6;
const TRIES_PER_ENDPOINT = 4;
/** Wait after a failed try (index = try number); only 429 and 504 are retried. */
const BACKOFF_SECONDS = [10, 30, 60];
const RETRYABLE_STATUSES = [429, 504];
const PAUSE_BETWEEN_TILES_SECONDS = 5;
/** A little over the query's own [timeout:180], so Overpass answers first. */
const REQUEST_TIMEOUT_MS = 200_000;
/** Kinds the pack does not carry yet; the layer shows them as unavailable. */
const MISSING_KINDS = ['speed_average', 'red_light', 'min_distance'];

const args = process.argv.slice(2);
const force = args.includes('--force');
const dryRun = args.includes('--dry-run');
const fresh = args.includes('--fresh'); // ignore cached tiles
const endpoints = process.env.UK_CAMERAS_OVERPASS
  ? process.env.UK_CAMERAS_OVERPASS.split(',').map((url) => url.trim())
  : DEFAULT_ENDPOINTS;

const seconds = (count) => sleep(count * 1000);

/** Keep the raw failed body (untrusted, never executed) for later fixtures. */
async function saveErrorBody(endpoint, status, bodyText) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const host = new URL(endpoint).hostname;
  const file = path.join(ERROR_DIR, `${stamp}-${host}.txt`);
  await mkdir(ERROR_DIR, { recursive: true });
  await writeFile(file, `HTTP ${status}\n\n${bodyText}`);
  console.log(`  saved failed body to ${path.relative(ROOT, file)}`);
}

/** One tile from one endpoint, retrying only overload answers. Throws on failure. */
async function fetchTileFrom(endpoint, query) {
  for (let attempt = 1; attempt <= TRIES_PER_ENDPOINT; attempt++) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': OVERPASS_USER_AGENT,
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const bodyText = await response.text();
    try {
      return { ...elementsFromOverpass(response.status, bodyText), bodyText };
    } catch (error) {
      await saveErrorBody(endpoint, response.status, bodyText);
      const canRetry =
        RETRYABLE_STATUSES.includes(response.status) &&
        attempt < TRIES_PER_ENDPOINT;
      if (!canRetry) throw error;
      const wait = BACKOFF_SECONDS[attempt - 1];
      console.log(`  ${error.message}; retrying in ${wait} s`);
      await seconds(wait);
    }
  }
}

/** Try each endpoint in order; the first clean answer wins. */
async function fetchTile(query) {
  const reasons = [];
  for (const endpoint of endpoints) {
    try {
      return await fetchTileFrom(endpoint, query);
    } catch (error) {
      reasons.push(`${new URL(endpoint).hostname}: ${error.message}`);
    }
  }
  throw new Error(reasons.join(' | '));
}

async function readOldTotals() {
  try {
    return cameraTotals(
      decodePack(JSON.parse(await readFile(PACK_FILE, 'utf8'))),
    );
  } catch {
    return null; // no previous pack, so nothing to guard against
  }
}

function readmeText(pack, totals, kindCounts) {
  const counts = Object.entries(kindCounts)
    .map(([kind, count]) => `- ${kind}: ${count}`)
    .join('\n');
  return `# UK camera pack

ALPR and fixed speed cameras in Great Britain and Northern Ireland, read from OpenStreetMap nodes. The ALPR layer reads UK cameras from this file instead of querying Overpass on every view.

- File: \`uk_cameras.json\` (rows are arrays in the order of its \`fields\` header)
- ${endpoints === DEFAULT_ENDPOINTS ? `Overpass endpoints, tried in order: ${DEFAULT_ENDPOINTS.join(', ')}` : 'Overpass endpoints: an operator-configured instance (set by UK_CAMERAS_OVERPASS)'}
- OSM data timestamp (\`osmBase\`): ${pack.osmBase} (the oldest of the tiles used, cached or fetched, so the pack never claims to be fresher than its oldest part)
- Generated: ${pack.generatedAt}
- Licence: ${pack.licence}. See https://www.openstreetmap.org/copyright
- Rebuild: \`node scripts/build-uk-cameras.mjs\` (\`--force\` overrides the 20% drop guard, \`--dry-run\` writes no pack or README)

## Node query

\`\`\`
${nodeQuery({ south: '<south>', west: '<west>', north: '<north>', east: '<east>' })}
\`\`\`

The box is split into ${TILE_ROWS} x ${TILE_COLS} tiles inside ${JSON.stringify(UK_BOX)}. Rows are deduplicated by OSM id, rows inside any non-UK country outline (for example Ireland, the Isle of Man or France) are dropped using the Natural Earth country outlines, and rows are sorted by OSM id.

## Counts

${counts}
- ALPR rows: ${totals.alpr}
- Speed rows: ${totals.speed}

A node tagged both ALPR and speed camera counts under both kinds.

## Not yet included

\`missingKinds\`: ${MISSING_KINDS.join(', ')}. Average-speed, red-light and minimum-distance cameras are not yet included.

## Limits

- Foreign coastal cameras outside the simplified Natural Earth coastline (tolerance 0.005–0.02°) can stay in the UK pack.
- NI cameras within about 1–2 km of the Irish border may be dropped where the simplified IE outline overlaps NI (about 47 km²).
- Isle of Man cameras are excluded: Natural Earth keeps it as its own country, outside the UK.
- Community-mapped and incomplete: OSM holds a fraction of real UK cameras (about 1,400 ALPR against roughly 12,000 fixed ANPR camera sets reported by the Home Office).
`;
}

async function main() {
  const tiles = splitBox(UK_BOX, TILE_ROWS, TILE_COLS);
  const rowsById = new Map();
  const osmBases = [];
  const missingTiles = [];
  let fetchedAny = false;
  for (const [index, tile] of tiles.entries()) {
    const name = `r${Math.floor(index / TILE_COLS)}-c${index % TILE_COLS}_${tile.south}_${tile.west}_${tile.north}_${tile.east}`;
    const cacheFile = path.join(TILE_CACHE_DIR, `${name}.json`);
    console.log(`Tile ${index + 1}/${tiles.length} ${name}`);
    let result = null;
    const age = fresh
      ? null
      : await stat(cacheFile).then(
          (info) => Date.now() - info.mtimeMs,
          () => null,
        );
    if (age !== null && age < TILE_CACHE_MAX_AGE_MS)
      result = elementsFromOverpass(200, await readFile(cacheFile, 'utf8'));
    if (result) console.log('  from cache');
    else {
      if (fetchedAny) await seconds(PAUSE_BETWEEN_TILES_SECONDS);
      fetchedAny = true;
      try {
        result = await fetchTile(nodeQuery(tile));
      } catch (error) {
        console.log(`  FAILED: ${error.message}`);
        missingTiles.push(name);
        continue; // keep going so one bad tile does not discard the rest
      }
      await mkdir(TILE_CACHE_DIR, { recursive: true });
      await writeFile(cacheFile, result.bodyText);
    }
    const { elements, osmBase } = result;
    if (osmBase) osmBases.push(osmBase);
    for (const element of elements) {
      const row = rowFromNode(element);
      if (row) rowsById.set(row.osmId, row); // tiles share edges, so ids repeat
    }
    console.log(`  ${elements.length} nodes`);
  }

  if (missingTiles.length)
    throw new Error(
      `${missingTiles.length} tile(s) still missing (cache kept; rerun to resume): ${missingTiles.join(', ')}`,
    );

  const countries = JSON.parse(await readFile(COUNTRIES_FILE, 'utf8'));
  const rows = keepUkRows([...rowsById.values()], countries).sort(
    (first, second) => first.osmId - second.osmId,
  );
  const totals = cameraTotals(rows);
  const kindCounts = {};
  for (const row of rows)
    for (const kind of row.kinds)
      kindCounts[kind] = (kindCounts[kind] || 0) + 1;
  console.log(
    `${rows.length} rows (${rowsById.size - rows.length} outside the UK dropped); totals ${JSON.stringify(totals)}; kinds ${JSON.stringify(kindCounts)}`,
  );
  if (dryRun) return;

  const problem = guardMessage(totals, await readOldTotals());
  if (problem && !force) throw new Error(problem);

  // The oldest tile timestamp is the conservative "data as of" for the whole pack.
  const osmBase = osmBases.sort()[0] ?? null;
  const pack = encodePack(rows, {
    osmBase,
    generatedAt: new Date().toISOString(),
    missingKinds: MISSING_KINDS,
  });
  const text = JSON.stringify(pack) + '\n';
  await mkdir(PACK_DIR, { recursive: true });
  await writeFile(PACK_FILE, text);
  await writeFile(README_FILE, readmeText(pack, totals, kindCounts));
  console.log(
    `${path.relative(ROOT, PACK_FILE)}: ${rows.length} cameras, ${Buffer.byteLength(text)} bytes, osmBase ${osmBase}`,
  );
}

main().catch((error) => {
  console.error(`Build failed: ${error.message}`);
  process.exit(1);
});
