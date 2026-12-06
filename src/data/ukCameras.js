// Pure logic for the committed UK camera pack (OSM nodes -> compact rows).
// The build script does the network and file I/O; everything here is testable offline.
import { decodeRing, polygonsContain } from './adminBoundaries.js';
import {
  isAlprSurveillanceType,
  normalizeDirection,
  textTag,
} from '../layers/alpr/records.js';

/** Great Britain plus Northern Ireland, with margin; Irish rows inside it are filtered out later. */
export const UK_BOX = { south: 49.8, west: -8.7, north: 60.9, east: 1.8 };

/** Column order of a pack row; the pack carries it as its `fields` header. */
export const PACK_FIELDS = [
  'osmId',
  'lon',
  'lat',
  'kinds',
  'directionDeg',
  'maxspeed',
  'operator',
  'ref',
  'lastVerified',
  'manufacturer',
  'model',
  'cameraType',
  'zone',
  'source',
];

/** `kinds` values that belong to the Speed Cameras layer (everything but `alpr`). */
export const SPEED_KINDS = [
  'speed_fixed',
  'speed_average',
  'red_light',
  'min_distance',
];

const KIND_ALPR = 'alpr';
const KIND_SPEED_FIXED = 'speed_fixed';
const OSM_BASE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const PACK_VERSION = 1;
const PACK_REGION = 'GB';
const PACK_LICENCE = 'ODbL 1.0, © OpenStreetMap contributors';
/** Fraction a total may fall before a rebuild is refused (design 5.1). */
const MAX_TOTAL_DROP = 0.2;

/**
 * Map one Overpass node to a pack row. Tags map exactly as `normalizeAlprNode`
 * does. A node that is both ALPR and `highway=speed_camera` keeps both kinds.
 * @returns {object|null} row keyed by PACK_FIELDS; null for an unusable node or no kind
 */
export function rowFromNode(element) {
  if (
    !element ||
    element.type !== 'node' ||
    !Number.isSafeInteger(element.id) ||
    element.id <= 0 ||
    !Number.isFinite(element.lat) ||
    Math.abs(element.lat) > 90 ||
    !Number.isFinite(element.lon) ||
    Math.abs(element.lon) > 180
  )
    return null;
  const tags = element.tags || {};
  const kinds = [];
  if (isAlprSurveillanceType(tags['surveillance:type'])) kinds.push(KIND_ALPR);
  if (tags.highway === 'speed_camera') kinds.push(KIND_SPEED_FIXED);
  if (!kinds.length) return null;
  return {
    osmId: element.id,
    lon: element.lon,
    lat: element.lat,
    kinds,
    directionDeg: normalizeDirection(
      tags['camera:direction'] ?? tags.direction,
    ),
    maxspeed: textTag(tags.maxspeed),
    operator: textTag(tags.operator),
    ref: textTag(tags.ref),
    lastVerified: textTag(tags.check_date) || textTag(tags['survey:date']),
    manufacturer: textTag(tags.manufacturer) ?? textTag(tags.brand),
    model: textTag(tags.model),
    cameraType: textTag(tags['camera:type']),
    zone: textTag(tags['surveillance:zone']),
    source: textTag(tags.source),
  };
}

/**
 * Parse an Overpass response, refusing anything that is not a clean result.
 * Overpass often answers an overloaded query with HTTP 200 and an HTML error
 * page, or with JSON carrying a `remark` plus partial elements; both must fail
 * the build rather than ship a short pack.
 * @returns {{elements: object[], osmBase: string|null}}
 */
export function elementsFromOverpass(status, bodyText) {
  if (status !== 200) throw new Error(`Overpass answered HTTP ${status}`);
  let body;
  try {
    body = JSON.parse(bodyText);
  } catch {
    throw new Error('Overpass body is not JSON (error page?)');
  }
  if (body?.remark) throw new Error(`Overpass remark: ${body.remark}`);
  if (!Array.isArray(body?.elements))
    throw new Error('Overpass body has no elements array');
  const osmBase = body.osm3s?.timestamp_osm_base ?? null;
  // The value is copied into the committed pack, so only a plain UTC timestamp may pass.
  if (
    osmBase !== null &&
    (typeof osmBase !== 'string' || !OSM_BASE_PATTERN.test(osmBase))
  )
    throw new Error('Overpass osm_base is not a UTC timestamp');
  return { elements: body.elements, osmBase };
}

/** Overpass QL for ALPR plus fixed speed nodes in a box. The ALPR regex matches `buildOverpassQuery`. */
export function nodeQuery({ south, west, north, east }) {
  const bbox = `(${south},${west},${north},${east})`;
  return (
    `[out:json][timeout:180];(node["man_made"="surveillance"]["surveillance:type"~"(^|;)\\s*ALPR\\s*(;|$)",i]${bbox};` +
    `node["highway"="speed_camera"]${bbox};);out body;`
  );
}

/** Split a box into rows x cols tiles that share edges, so no point falls in a gap. */
export function splitBox(box, rows, cols) {
  // The last edge is the box edge itself, so float steps never leave a sliver.
  const edge = (from, to, index, count) =>
    index === count ? to : from + ((to - from) * index) / count;
  const tiles = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      tiles.push({
        south: edge(box.south, box.north, row, rows),
        north: edge(box.south, box.north, row + 1, rows),
        west: edge(box.west, box.east, col, cols),
        east: edge(box.west, box.east, col + 1, cols),
      });
    }
  }
  return tiles;
}

/** Decoded outlines of every non-GB country in the countries pack. */
export function decodeForeignOutlines(countriesPack) {
  const { decimals } = countriesPack.meta;
  return countriesPack.features
    .filter((feature) => feature.iso2 !== PACK_REGION)
    .map((feature) =>
      feature.polygons.map((polygon) =>
        polygon.map((ring) => decodeRing(ring, feature.d ?? decimals)),
      ),
    );
}

/** Whether a point falls inside any of the decoded foreign outlines. */
export function insideForeignOutline(foreignOutlines, lat, lon) {
  return foreignOutlines.some((polygons) =>
    polygonsContain(polygons, lat, lon),
  );
}

/**
 * Drop rows that fall inside any non-GB country outline. Excluding (rather
 * than requiring a UK match) means a coarse coastline never drops a real UK
 * coastal camera.
 */
export function keepUkRows(rows, countriesPack) {
  const foreignOutlines = decodeForeignOutlines(countriesPack);
  return rows.filter(
    (row) => !insideForeignOutline(foreignOutlines, row.lat, row.lon),
  );
}

/** ALPR total and combined speed-kind total; relations move cameras between speed kinds, so these two are what the guard compares. */
export function cameraTotals(rows) {
  return {
    alpr: rows.filter((row) => row.kinds.includes(KIND_ALPR)).length,
    speed: rows.filter((row) =>
      row.kinds.some((kind) => SPEED_KINDS.includes(kind)),
    ).length,
  };
}

/** A reason to refuse the rebuild when a total fell more than 20%, else null. */
export function guardMessage(newTotals, oldTotals) {
  if (!oldTotals) return null;
  const problems = Object.keys(oldTotals)
    .filter(
      (total) => newTotals[total] < oldTotals[total] * (1 - MAX_TOTAL_DROP),
    )
    .map(
      (total) =>
        `${total} fell from ${oldTotals[total]} to ${newTotals[total]}`,
    );
  return problems.length
    ? `${problems.join('; ')} (more than ${MAX_TOTAL_DROP * 100}% drop; use --force to override)`
    : null;
}

/** Rows (objects) to the on-disk pack: arrays in PACK_FIELDS order under a `fields` header. */
export function encodePack(rows, { osmBase, generatedAt, missingKinds }) {
  return {
    version: PACK_VERSION,
    region: PACK_REGION,
    osmBase,
    generatedAt,
    licence: PACK_LICENCE,
    missingKinds,
    fields: PACK_FIELDS,
    cameras: rows.map((row) => PACK_FIELDS.map((field) => row[field])),
  };
}

/** Inverse of encodePack; reads columns by the pack's own `fields` header. */
export function decodePack(pack) {
  return pack.cameras.map((values) =>
    Object.fromEntries(
      pack.fields.map((field, index) => [field, values[index]]),
    ),
  );
}
