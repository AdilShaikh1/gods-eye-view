import { loadBundledJson } from '../../data/bundledJson.js';
import { decodePack } from '../../data/ukCameras.js';
import { QUERY_LIMIT } from './policy.js';
import { nearestToCentre } from './records.js';

const UK_PACK_URL = new URL(
  '../../data/local_data/uk_cameras/uk_cameras.json',
  import.meta.url,
);
const KIND_ALPR = 'alpr';
// osmBase is an ISO timestamp; the first ten characters are the YYYY-MM-DD date.
const DATE_LENGTH = 10;
const OSM_ATTRIBUTION = {
  name: 'OpenStreetMap',
  text: '© OpenStreetMap contributors, ODbL',
  href: 'https://www.openstreetmap.org/copyright',
};

/** Pack row to the record shape `normalizeAlprNode` produces, plus `packDate`. */
function recordFromRow(row, packDate) {
  return {
    id: `alpr:${row.osmId}`,
    osmId: row.osmId,
    latitude: row.lat,
    longitude: row.lon,
    operator: row.operator,
    manufacturer: row.manufacturer,
    model: row.model,
    cameraType: row.cameraType,
    zone: row.zone,
    directionDeg: row.directionDeg,
    ref: row.ref,
    lastVerified: row.lastVerified,
    source: row.source,
    packDate,
  };
}

/**
 * ALPR cameras from the committed UK pack, read once on first use.
 * @param {{loadPack?: () => Promise<object>}} [options] Pack loader (injectable for a failed load).
 */
export function createUkPackAlprSource({
  loadPack = () => loadBundledJson(UK_PACK_URL),
} = {}) {
  let loaded = null;
  let packDate = null;
  const load = () => {
    // A rejected load is forgotten so the next view retries it.
    loaded ??= loadPack()
      .then((pack) => {
        packDate =
          typeof pack.osmBase === 'string'
            ? pack.osmBase.slice(0, DATE_LENGTH)
            : null;
        return decodePack(pack).filter((row) => row.kinds.includes(KIND_ALPR));
      })
      .catch((error) => {
        loaded = null;
        throw error;
      });
    return loaded;
  };
  return {
    async recordsIn(box, signal) {
      const rows = await load();
      signal?.throwIfAborted();
      return rows
        .filter(
          (row) =>
            row.lat >= box.south &&
            row.lat <= box.north &&
            row.lon >= box.west &&
            row.lon <= box.east,
        )
        .map((row) => recordFromRow(row, packDate));
    },
    packDate: () => packDate,
    attribution: OSM_ATTRIBUTION,
  };
}

/** Tile source plus the UK pack; a pack failure never breaks the tile result. */
export function createUkAugmentedAlprSource(tileSource, ukSource) {
  return {
    async fetch(box, signal) {
      const [tile, ukRecords] = await Promise.all([
        tileSource.fetch(box, signal),
        ukSource.recordsIn(box, signal).catch(() => {
          // An abort must still surface; only a failed pack load is swallowed.
          signal?.throwIfAborted();
          return [];
        }),
      ]);
      if (!ukRecords.length) return tile;
      const byId = new Map(tile.records.map((record) => [record.id, record]));
      for (const record of ukRecords) byId.set(record.id, record);
      const merged = [...byId.values()];
      return {
        ...tile,
        records:
          merged.length > QUERY_LIMIT
            ? nearestToCentre(merged, box, QUERY_LIMIT)
            : merged,
        saturated: tile.saturated || merged.length >= QUERY_LIMIT,
        noCoverage: false,
        coverage: box,
      };
    },
    detailZoom: tileSource.detailZoom,
    label: tileSource.label,
    attribution: tileSource.attribution,
    destroy: () => tileSource.destroy(),
  };
}
