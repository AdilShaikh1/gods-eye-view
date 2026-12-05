# UK camera pack: ALPR and speed cameras

Author: Adil Shaikh · Date: 2026-12-04 · Status: draft for review · Fork-only, upstream-ready later

## 1. Intent

God's Eye View shows mapped ALPR cameras only in the US and Canada, and it has no speed-camera layer. Over Bristol and Reading the camera layers are empty. This design adds UK coverage for both, from OpenStreetMap, so the globe shows where community-mapped enforcement and surveillance cameras are across the UK.

Adil wants live, honest data. Every point on the map must be a real mapped camera, never a simulated or inferred one, and the layer must say plainly that the data is community-mapped and incomplete.

## 2. Goals, non-goals, anti-goals

Goals:

- The existing **Mapped ALPR Cameras** layer shows UK cameras, alongside its current US/Canada coverage.
- A new **Speed Cameras** layer shows every UK enforcement camera type OSM records: fixed speed, average-speed, red-light and minimum-distance.
- Each camera card shows its type, speed limit and facing direction when OSM has them.
- One build script produces one small pack file. The pack is committed, so the app works out of the box.
- The layer row shows how old the pack is.

Non-goals:

- Camera images or live feeds. These cameras publish none.
- Mobile speed-camera sites. They are not fixed points.
- Countries outside the UK. The region is one constant in the script.
- Upstream PR polish now: translations into 13 locales, the screen recording, `docs/CURRENT-STATE.md`. The code follows upstream's structure so that polish can follow later.

Anti-goals (a failure even if it works):

- Querying a public Overpass server while the app runs. Upstream removed that on purpose (commit `f4fcf267c`).
- Presenting the data as complete or current. OSM has about 1,415 UK ALPR cameras; the Home Office reports about 12,000 fixed ANPR camera sets.
- A failed or partial build silently replacing a good pack.

## 3. Facts this design rests on

Measured on 2026-12-04 unless noted.

| Fact | Value | Source |
| --- | --- | --- |
| UK fixed speed cameras in OSM (`highway=speed_camera`) | 3,506 | Overpass, OSM base 2026-12-04T17:25Z |
| UK ALPR cameras in OSM (`surveillance:type` contains `ALPR`) | 1,415 | same query |
| Bristol box (51.38,-2.75 to 51.54,-2.45) | 50 speed, 8 ALPR | same query |
| Reading box (51.40,-1.05 to 51.49,-0.90) | 54 speed, 0 ALPR | same query |
| One UK-wide query for both tags | 43 s, 963 KB raw, about 234 KB compact | same query |
| Enforcement relations (average-speed, red-light) | **Not yet fetched.** Two attempts returned 504 | `maps.mail.ru` |
| Public Overpass instances | `maps.mail.ru` answers. `overpass-api.de` returns 406 to us. `overpass.private.coffee` returned a database error. `overpass.kumi.systems` returned an error page | probes on 2026-12-04 |
| Area queries (`area["ISO3166-1"="GB"]`) | Failed once with an area-dispatcher error. Bounding boxes avoid the dispatcher | `maps.mail.ru` |
| DeFlock extracts | Only `us` and `ca` exist. `gb` and `uk` return 404 | `tiles.dontgetflocked.com` |

## 4. Approaches considered

| Approach | Trade-off | Decision |
| --- | --- | --- |
| **A. Pack built from one Overpass query** | Tiny download, committed pack, no runtime dependency. Depends on a public instance at build time only | **Chosen** |
| B. Self-hosted Overpass via `OVERPASS_UPSTREAMS` | Near-live data and reuses `createOverpassAlprSource`, but means running a UK Overpass server | Rejected: too much upkeep for data that changes slowly |
| C. Public Overpass at runtime | Live, but loads volunteer servers on every pan | Rejected: anti-goal, upstream removed it |
| D. Filter Geofabrik's UK extract | No public Overpass needed, but a 2.3 GB download per rebuild | Rejected as default. Kept as the fallback if every Overpass instance disappears |

## 5. Design

### 5.1 Build script: `scripts/build-uk-cameras.mjs`

- Queries Overpass with a **bounding box**, not an area, and splits the UK box (49.8,-8.7 to 60.9,1.8) into tiles, 4 × 6 (24), so no single request times out.
- Fetches, per tile:
  - ALPR nodes: `man_made=surveillance` with `surveillance:type` matching `ALPR`, case-insensitive. This reuses the semicolon-aware match in `buildOverpassQuery` (`src/layers/alpr/records.js`).
  - Fixed speed nodes: `highway=speed_camera`.
  - Enforcement relations: `type=enforcement` with `enforcement` in `maxspeed`, `average_speed`, `traffic_signals`, `mindistance`, plus their `device`, `from` and `to` member nodes.
- Tries an ordered endpoint list. The default is `maps.mail.ru` first. An environment variable `UK_CAMERAS_OVERPASS` (comma-separated) overrides it. It sends the app's user agent, `OVERPASS_USER_AGENT` from `server/providers/overpass/constants.js`.
- Waits 5 s between fetched tiles and makes 4 tries per endpoint on 429 and 504, waiting 10, 30 and 60 s, so one build stays polite to a volunteer server.
- Caches each good tile in `.cache/uk-cameras/tiles/` and reuses it for 24 h, so a failed run resumes where it stopped. `--fresh` ignores the cache. Failed tiles are never cached. The pack's `osmBase` is the oldest tile's.
- Drops points inside any **non-UK** country outline in `src/data/local_data/natural_earth/countries.json`. An exclusion filter means a coarse coastline never drops a real UK coastal camera.
- Runs the **node query** (ALPR and fixed speed) and the **relation query** (enforcement) as two separate passes. The node pass is required. The relation pass is optional: if it fails, the pack is still written, and its `missingKinds` field lists `speed_average`, `red_light` and `min_distance`, and the README says why.
- Merges a `highway=speed_camera` node that is also a relation `device` into one record, and **adds** the relation's type to that record's `kinds`. A camera tagged both ALPR and speed, such as an average-speed camera that reads plates, keeps both kinds and appears in both layers (Adil's decision, 2026-12-04).
- Writes `src/data/local_data/uk_cameras/uk_cameras.json` and a `README.md` beside it with provenance: endpoint, query, OSM base timestamp, counts per type, missing kinds, and the ODbL licence.
- **Never replaces a good pack with a worse one.** If any node-pass tile fails, the script exits non-zero and leaves the committed pack untouched. The drop guard compares two totals, not per-kind counts: ALPR, and all speed kinds combined. Relations move cameras between speed kinds, so a per-kind guard would trip when relations start working. If either total drops more than 20% below the committed pack, the script stops. A `--force` flag overrides it.

### 5.2 Pack format

One JSON file, about 500 KB (measured 2026-12-04: 505,602 bytes for 4,922 cameras with the 14 fields below; the earlier 234 KB estimate assumed 6 fields):

```json
{
  "version": 1,
  "region": "GB",
  "osmBase": "2026-12-04T17:25:06Z",
  "generatedAt": "2026-12-04T17:30:00Z",
  "licence": "ODbL 1.0, © OpenStreetMap contributors",
  "missingKinds": [],
  "fields": ["osmId", "lon", "lat", "kinds", "directionDeg", "maxspeed", "operator", "ref", "lastVerified", "manufacturer", "model", "cameraType", "zone", "source"],
  "cameras": [[123456, -2.5879, 51.4545, ["alpr", "speed_average"], 90, "50 mph", null, null, "2024-05-01", null, null, null, null, null]]
}
```

`kinds` is a non-empty list drawn from `alpr`, `speed_fixed`, `speed_average`, `red_light`, `min_distance`. A camera can hold more than one. Rows are arrays with a `fields` header, which keeps the file small and stays easy to read in a diff.

The last five fields carry the tags US ALPR cards already show: `manufacturer` (falling back to `brand`), `model`, `cameraType`, `zone` and `source`, mapped exactly as `normalizeAlprNode` maps them. UK ALPR cards then match US ones. Speed rows mostly leave them null.

### 5.3 ALPR layer: combined source

- New `createUkPackAlprSource()` loads the pack once with `loadBundledJson` (`src/data/bundledJson.js`). It returns rows whose `kinds` include `alpr`, inside the query box, as records in the shape `normalizeAlprNode` produces (`id: 'alpr:<osmId>'`, `latitude`, `longitude`, `directionDeg`, `operator`, `ref`, `lastVerified`, `source`).
- New `createUkAugmentedAlprSource(tileSource, packSource)` exposes the same surface the layer calls: `fetch`, `detailZoom`, `label`, `attribution`, `destroy`. Its `fetch`:
  - Calls both sources and merges records by `id`.
  - Sets `noCoverage` to false when the pack has records, or when the box overlaps `UK_BOX` and its centre is not inside another country's outline. The tile source says `noCoverage` for any view east of -50° longitude (`src/layers/alpr/source.js:109`), so the pack must be able to clear it. A box outside `UK_BOX` goes to the tile source alone. A failed pack load leaves the tile result unchanged.
  - For pack-only views, reports `coverage` as the snapped query box, `stale: false`, and `saturated` when the merged count reaches `QUERY_LIMIT`.
- The output must pass `validateAlprSnapshot` (`src/layers/alpr/records.js`).
- The layer reads `source.label` once, at construction (`src/layers/alpr/index.js:289`), so the augmented source keeps the tile source's translated label, "OpenStreetMap · community mapped", which is true for both sources. The UK pack's OSM date appears on each UK camera card as "Pack date: 2026-12-04" and in the pack README, not in the label.
- Wire the combined source into all three places that build the ALPR source: the slot default in `src/data/alprCameras.js`, the standalone default in `src/standalone/layerSources.js`, and the analyst tools in `src/tools/services.js`.
- In the analyst tools, `find_alpr_cameras` (`src/tools/queries/surveillance.js`) changes its description and its no-coverage message from "US and Canada" to "US, Canada and UK". A `find_speed_cameras` tool is out of scope for now.

### 5.4 Speed Cameras layer

- A new layer, `speed-cameras`, in the panel group that holds Mapped ALPR Cameras.
- Draws every pack row whose `kinds` include any of `speed_fixed`, `speed_average`, `red_light` or `min_distance`, as a point coloured by its speed kind, with a facing wedge when `directionDeg` is known. If a row also has `alpr`, the card says the camera also reads number plates.
- Each card shows kind, speed limit, direction, operator, reference, last-verified date and a link to the OSM node.
- Average-speed zones appear as their device points in this version. Drawing the zone as a line from its `from` to its `to` member is a later step.
- Starting template: the `local-dams` layer, one `createLocalGeoJsonLayer` call in `src/data/infrastructure.js`. If that core cannot show per-feature card fields or a direction wedge, follow the ALPR layer's overlay pattern instead. The builder decides after reading `src/data/localGeojsonCore.js`.
- Registration points, following ALPR's own:
  - Share-link token: reserve with `npm run layer-token:next -- speed-cameras`, and update the pinned count test.
  - Catalog, source composition and standalone defaults.
  - Panel group, layer names, voice manifest, smart layers, loading feedback and styles.
  - Credit in `src/data/dataCredits.js` and an entry in `DATA_SOURCES.md`.

### 5.5 What the user sees

- The Speed Cameras row reads "UK · OSM as of 4 Dec 2026 · community-mapped, incomplete". It is a new layer, so it can read the pack date after loading.
- The Mapped ALPR Cameras row keeps its static label (see 5.3). UK ALPR cards show "Pack date: 2026-12-04".
- If the pack lists `missingKinds`, the Speed Cameras row adds "average-speed and red-light not yet loaded".
- Both layers add "© OpenStreetMap contributors, ODbL" to the attribution list while on, as ALPR does today.

### Pseudo-code

```text
# build-uk-cameras.mjs
committed_pack = read_json_or_none(PACK_PATH)
non_uk_outlines = countries_except("GB", NATURAL_EARTH_COUNTRIES)
raw_elements = []
for tile in split_box(UK_BOX, rows=4, cols=6):
    response = cached_tile(tile, max_age_hours=24) unless --fresh
    if response is none:
        response = first_successful(OVERPASS_ENDPOINTS, endpoint ->
            post_with_backoff(endpoint, camera_query(tile), tries=4, waits=[10, 30, 60], retry_on=[429, 504]))
        if response is none: missed_tiles.append(tile); continue   # failed tiles are never cached
        write_tile_cache(tile, response)
        wait(POLITE_DELAY_SECONDS)
    raw_elements += response.elements
if missed_tiles: fail("tiles missed: " + missed_tiles, keep committed_pack)   # no pack written

cameras_by_osm_id = {}
for node in raw_elements where node.type == "node":
    node_kinds = []
    if is_alpr(node.tags):                    node_kinds.append("alpr")
    if node.tags.highway == "speed_camera":   node_kinds.append("speed_fixed")
    if node_kinds: cameras_by_osm_id[node.id] = camera_row(node, kinds=node_kinds)

relation_elements = optional_pass(relation_query)        # may be empty; then missingKinds is set
for relation in relation_elements:
    speed_kind = ENFORCEMENT_KIND[relation.tags.enforcement]   # maxspeed->speed_fixed, average_speed->speed_average, ...
    for device in relation.members where role == "device":
        row = cameras_by_osm_id.get(device.ref) or camera_row(node_of(device), kinds=[])
        # a relation refines the speed kind; it never removes "alpr"
        row.kinds = [k for k in row.kinds if not is_speed_kind(k)] + [speed_kind]
        row.maxspeed = row.maxspeed or relation.tags.maxspeed
        cameras_by_osm_id[device.ref] = row

kept_rows = [row for row in cameras_by_osm_id.values()
             if not inside_any(row.lon, row.lat, non_uk_outlines)]
if committed_pack and two_totals_dropped_more_than(kept_rows, committed_pack, 0.20) and not FORCE:  # ALPR total, and any speed kind total
    fail("count dropped", keep committed_pack)
write_json(PACK_PATH, pack(kept_rows, osm_base=oldest(tile.osm3s.timestamp_osm_base for tile in tiles)))
write_readme(PACK_DIR, provenance)

# combined ALPR source, fetch(query_box)
tile_result = tile_source.fetch(query_box)            # US/CA; noCoverage east of -50°
pack_records = pack_source.records_in(query_box)      # UK rows whose kinds include "alpr"
merged = merge_by_id(tile_result.records, pack_records)
return {
    records: merged,
    stale: tile_result.stale,
    saturated: len(merged) >= QUERY_LIMIT,
    noCoverage: tile_result.noCoverage and not uk_covered,  # pack records, or UK_BOX overlap with the centre outside other countries
    coverage: query_box if uk_covered else tile_result.coverage,
}
```

## 6. Testing

- Unit tests with **real data**: record today's Overpass responses for the Bristol box as fixtures under the test folder. No synthetic records.
- The build script parses the fixtures into the expected rows and kinds, merges relation devices with nodes, filters non-UK points, and refuses to overwrite a pack when a count drops.
- The combined source: `noCoverage` clears when the pack has records or the box is a UK box centred on the UK (Reading), stays set for Dublin and Boulogne-sur-Mer, and a failed pack load leaves the tile result unchanged; records merge by id, and output passes `validateAlprSnapshot`.
- End to end in the running app, by eye and by count:
  - Bristol box: 8 ALPR and about 50 speed cameras.
  - Reading box: about 54 speed cameras and 0 ALPR.
  - Exact counts may move as OSM changes; record the pack's own counts in the test log.
- `npm test` stays green. `npm run test:track` waits until the upstream-ready pass.

## 7. Delivery

Three branches, each about 400 changed lines or fewer, not counting the generated pack:

1. `feature/uk-alpr-pack`: build script with the node pass only, the pack (ALPR and fixed speed), the combined ALPR source, the analyst-tool wording, and tests from real recorded node responses.
2. `feature/speed-cameras-layer`: the new layer, reading fixed speed cameras from the same pack.
3. `feature/speed-camera-enforcement`: the relation pass (average-speed, red-light, minimum-distance) and its tests. This starts once a real relation response can be recorded as a fixture, since synthetic test data is ruled out.

Prerequisite: Adil creates his fork (`gh repo fork --remote`). Adil runs every git command.

## 8. Risks

- **Enforcement relations are unproven.** Both test queries returned 504. The relation pass is optional and lives in its own branch, so branches 1 and 2 never wait on it.
- **One public instance answers today.** If it stops, the script fails safely and keeps the committed pack. Approach D is the fallback.
- **OSM coverage is partial,** roughly a tenth of real UK ANPR cameras. The layer rows say so.
- **The pack is an ODbL database.** Committing it means the pack file stays under ODbL inside an MIT repository. The README beside the pack says so, as `local_data/dams` already does.

## 9. Calls made without Adil, for review

- Rebuild only when the script is run; show the pack date in the layer rows, with no age warning.
- UK only, as one constant in the script.
- Exclusion filter against Natural Earth outlines, not inclusion.
- Bounding-box tiles, not an area query.
- A 20% count-drop guard, with `--force` to override.
- Average-speed zones as points first, lines later.
- The pack format of arrays with a `fields` header.
- Relations as a separate optional pass, recorded in `missingKinds`, in their own third branch.
- The drop guard on two totals (cameras with `alpr`, cameras with any speed kind), not per kind.
- A static, two-source label on the ALPR row, with the UK pack date on each UK card.
- UK ALPR rows carry the same five tags US cards show.
- The ALPR analyst tool's wording updated in branch 1; no speed-camera analyst tool yet.

## 10. Left to the builder

- Whether `createLocalGeoJsonLayer` can show per-feature card fields and a direction wedge, or whether the Speed Cameras layer follows the ALPR overlay pattern.
- Exact tile split and wait time, within one polite build of a few minutes.
- Colours per camera kind, kept distinct from ALPR's `#52d4ff`.
