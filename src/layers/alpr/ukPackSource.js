import { loadBundledJson } from '../../data/bundledJson.js';
import {
  decodeForeignOutlines,
  decodePack,
  insideForeignOutline,
  UK_BOX,
} from '../../data/ukCameras.js';
import { QUERY_LIMIT } from './policy.js';
import { nearestToCentre } from './records.js';

const UK_PACK_URL = new URL(
  '../../data/local_data/uk_cameras/uk_cameras.json',
  import.meta.url,
);
const COUNTRIES_URL = new URL(
  '../../data/local_data/natural_earth/countries.json',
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
 * @param {{loadPack?: () => Promise<object>, loadCountries?: () => Promise<object>}} [options]
 *   Pack and country-outline loaders (injectable for a failed load).
 */
export function createUkPackAlprSource({
  loadPack = () => loadBundledJson(UK_PACK_URL),
  loadCountries = () => loadBundledJson(COUNTRIES_URL),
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
  // Read only when a UK-rectangle box has no pack cameras; a failed read is
  // forgotten so the next view retries it.
  let foreignOutlines = null;
  const loadForeignOutlines = () => {
    foreignOutlines ??= loadCountries()
      .then(decodeForeignOutlines)
      .catch((error) => {
        foreignOutlines = null;
        throw error;
      });
    return foreignOutlines;
  };
  return {
    /**
     * Whether the box centre is not inside another country. Without the
     * outlines, the UK rectangle alone decides, so a failed read never breaks ALPR.
     */
    async centreOutsideForeignCountry(box, signal) {
      try {
        const outlines = await loadForeignOutlines();
        return !insideForeignOutline(
          outlines,
          (box.south + box.north) / 2,
          (box.west + box.east) / 2,
        );
      } catch {
        signal?.throwIfAborted();
        return true;
      }
    },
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

/** Whether any part of the box lies in the area the UK pack covers. */
function boxOverlapsUk(box) {
  return (
    box.south <= UK_BOX.north &&
    box.north >= UK_BOX.south &&
    box.west <= UK_BOX.east &&
    box.east >= UK_BOX.west
  );
}

/** Tile source plus the UK pack; a pack failure never breaks the tile result. */
export function createUkAugmentedAlprSource(tileSource, ukSource) {
  return {
    async fetch(box, signal) {
      // Views outside the UK rectangle never touch the pack.
      if (!boxOverlapsUk(box)) return tileSource.fetch(box, signal);
      const [tile, ukRecords] = await Promise.all([
        tileSource.fetch(box, signal),
        ukSource.recordsIn(box, signal).catch(() => {
          // An abort must still surface; only a failed pack load is swallowed.
          signal?.throwIfAborted();
          return null; // a failed load, unlike an empty result, says nothing about coverage
        }),
      ]);
      if (ukRecords === null) return tile;
      if (
        !ukRecords.length &&
        !(await ukSource.centreOutsideForeignCountry(box, signal))
      )
        return tile;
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
