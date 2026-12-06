# UK Camera Pack Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (with the review-seats skill) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Use the ponytail skill for every coding task and the file-search skill for every codebase search.

**Goal:** Show community-mapped UK ALPR cameras in the existing Mapped ALPR Cameras layer, and UK speed cameras in a new layer, from one committed OpenStreetMap pack.

**Architecture:** Pure functions in `src/data/ukCameras.js` turn Overpass elements into compact pack rows and filter out non-UK points. A thin build script does the network and file work. A combined ALPR source merges DeFlock's US/CA tiles with UK pack rows. A local GeoJSON layer draws speed cameras from a `.geojsonl` file the same script writes.

**Tech Stack:** Node 26 ESM, `node:test`, CesiumJS (through the app's layer cores), Overpass QL.

**Spec:** `docs/brainstorms/2026-12-04/uk-camera-pack/design.md` (approved 2026-12-04)

## Global Constraints

- Node `>=24.14.0 <25 || >=26 <27`; no new dependencies.
- No network calls at app runtime for this feature; Overpass is used by the build script only.
- Tests use real recorded data only, never synthetic records.
- Pack path `src/data/local_data/uk_cameras/uk_cameras.json`; speed file `src/data/local_data/uk_cameras/speed_cameras.geojsonl`; provenance `src/data/local_data/uk_cameras/README.md`.
- UK box `{ south: 49.8, west: -8.7, north: 60.9, east: 1.8 }`; region constant `GB`.
- Default endpoint list: `https://maps.mail.ru/osm/tools/overpass/api/interpreter`; override with env `UK_CAMERAS_OVERPASS` (comma-separated). User agent: `OVERPASS_USER_AGENT` from `server/providers/overpass/constants.js`.
- Drop guard: stop when the `alpr` total or the speed total falls more than 20% below the committed pack; `--force` overrides.
- Licence text: `ODbL 1.0, © OpenStreetMap contributors`.
- Branch size: about 400 changed lines or fewer, not counting generated pack files and fixtures.
- Git: Adil runs every git command. Each task ends with a change summary and a command block. Commit subjects have no ticket key, no backticks, no `$()`, and no AI mention.

## Review Focus

1. **Pack missing or unreadable at runtime.** Expected: the ALPR layer still shows US/Canada cameras and the UK simply shows none. Test in Task 3.
2. **A view near the Irish border.** Expected: only UK cameras; Republic of Ireland cameras never enter the pack. Test in Task 1, with a real Dublin fixture.
3. **Overpass answers HTTP 200 with an error body** (a `remark` runtime error, or an HTML error page). Expected: treated as a failed tile, never as "zero cameras". Test in Task 1, with the real error bodies seen on 2026-12-04.
4. **First build, no committed pack yet.** Expected: the guard passes and the pack is written. Test in Task 1.
5. **A camera returned by two neighbouring tiles.** Expected: one row. Test in Task 1.

## File Structure

| File | Responsibility | Branch |
| --- | --- | --- |
| `src/data/ukCameras.js` (create) | Pure pack logic: rows from nodes, Overpass response check, UK filter, guard, pack encode/decode, speed features | 1, 2 |
| `src/data/ukCameras.test.mjs` (create) | Tests for the above, on recorded fixtures | 1, 2 |
| `scripts/build-uk-cameras.mjs` (create) | IO shell: tiles, endpoints, backoff, read/write files | 1, 2 |
| `src/data/fixtures/uk-cameras/*.json` (create) | Real recorded Overpass responses and error bodies | 1 |
| `src/data/local_data/uk_cameras/*` (generated) | The pack, speed GeoJSON lines, README | 1, 2 |
| `src/layers/alpr/ukPackSource.js` (create) | UK pack ALPR source and the combined source | 1 |
| `src/layers/alpr/ukPackSource.test.mjs` (create) | Tests for the above | 1 |
| `src/data/alprCameras.js`, `src/standalone/layerSources.js:65`, `src/tools/services.js:86` (modify) | Use the combined source | 1 |
| `src/layers/alpr/presentation.js:403-418` (modify) | Card shows the UK pack date | 1 |
| `src/tools/queries/surveillance.js:24,53-54` (modify) | Coverage wording includes the UK | 1 |
| `src/data/infrastructure.js` and the registration points (modify) | Speed Cameras layer | 2 |

### Pseudo-code

```text
# src/data/ukCameras.js (pure)
rowFromNode(node):
    kinds = []
    if isAlprSurveillanceType(node.tags["surveillance:type"]): kinds += ["alpr"]
    if node.tags.highway == "speed_camera":                      kinds += ["speed_fixed"]
    if not kinds or not finite(node.lat, node.lon): return null
    return { osmId, lon, lat, kinds, directionDeg, maxspeed, operator, ref,
             lastVerified, manufacturer, model, cameraType, zone, source }   # tags mapped as normalizeAlprNode maps them

elementsFromOverpass(status, bodyText):
    if status != 200 or body is not JSON or json.remark mentions "error" or "runtime":
        throw OverpassFailure(reason)
    return { elements: json.elements, osmBase: json.osm3s.timestamp_osm_base }

keepUkRows(rows, countries):
    non_uk_parts = decoded polygons of every feature whose iso2 != "GB"
    return [row for row in rows if not polygonsContain(non_uk_parts, row.lat, row.lon)]

guardMessage(newTotals, oldTotals):
    if oldTotals is null: return null
    for key in ["alpr", "speed"]:
        if newTotals[key] < oldTotals[key] * 0.8: return "<key> dropped from X to Y"
    return null

# scripts/build-uk-cameras.mjs (IO)
committed = readPackOrNull()
rows_by_id = {}
missed_tiles = []
for tile in splitBox(UK_BOX, rows=4, cols=6):                       # 24 tiles
    cached = readTileCache(tile) unless --fresh                       # .cache/uk-cameras/tiles/, reused for 24 h
    result = cached or firstAnswer(endpoints, e -> postWithBackoff(e, nodeQuery(tile)))   # retries 429/504, 4 tries, waits 10/30/60 s
    if result failed: missed_tiles.append(tile); continue             # failed tiles are never cached
    if result was fetched: writeTileCache(tile, result); wait 5 s
    for node in result.elements: row = rowFromNode(node); if row: rows_by_id[row.osmId] = row   # dedupes tile seams
if missed_tiles: exit 1 listing them, no pack written
rows = keepUkRows(values(rows_by_id), naturalEarthCountries)
if guardMessage(totals(rows), totals(committed)) and not --force: exit 1, pack untouched
write pack (missingKinds = ["speed_average","red_light","min_distance"]), README, speed .geojsonl (branch 2)

# src/layers/alpr/ukPackSource.js, combined fetch(box)
if box does not overlap UK_BOX: return tileSource.fetch(box)
[tile, ukRecords] = await both(tileSource.fetch(box), packSource.recordsIn(box) catching errors -> null)
if ukRecords is null: return tile                      // a failed pack load says nothing about coverage
merged = mergeById(tile.records, ukRecords)
return { ...tile, records: merged,
         saturated: tile.saturated or merged.length >= QUERY_LIMIT,
         noCoverage: tile.noCoverage and not ukCovered,  // records, or UK_BOX overlap with the centre outside other countries
         coverage: ukCovered ? box : tile.coverage }
```

## Review process and stop rule

- Every task gets three review seats: logic and correctness overseer, code quality, and security. Security reviews Tasks 2 and 3 (network calls, file writes, what ships) and Task 6 (public docs and credits). Where it is skipped, the ledger says why.
- **Local gate before any seat round:** every check CI runs, the way CI runs it (`npm test`, `npm run format:check`, `npm run build`, `npm run check:boundaries`, `npm run layer-token:check -- --base-ref origin/main`, `npm run library:check`, `npm run doctor`, `npm run qa:conformance`, `npm run qa:stub-boot`, and `npm run qa:street-level:fixtures -- --strict --url http://localhost:4173` against `vite preview` built with the dummy Mapillary token), every earlier fixture test, and a comparison of pack counts against the previous pack that lists anything now missing. Seats start only when it is clean.
- **Stop rule:** at most two seat rounds per branch. After that, only a leak, a regression or a broken documented promise triggers another round. Other edge cases go into the README as limits.
- **Branch end:** run the app (`npm run dev`), check the real view by eye and by count, then `npm run test:track` with the dev server up.

---

## Branch 1: `feature/uk-alpr-pack`

Prerequisite: Adil has forked the repo (`gh repo fork --remote`) and created this branch from `main`.

### Task 1: Pack logic and recorded fixtures

**Files:**
- Create: `src/data/ukCameras.js`, `src/data/ukCameras.test.mjs`
- Create: `src/data/fixtures/uk-cameras/bristol-nodes.json`, `src/data/fixtures/uk-cameras/dublin-nodes.json`, `src/data/fixtures/uk-cameras/error-504.html`

**Interfaces:**
- Consumes: `isAlprSurveillanceType` (`src/layers/alpr/records.js`), `decodeRing` and `polygonsContain` (`src/data/adminBoundaries.js`).
- Produces:
  - `UK_BOX`, `PACK_FIELDS` (the 14 names in design §5.2, `kinds` 4th), `SPEED_KINDS = ['speed_fixed','speed_average','red_light','min_distance']`
  - `rowFromNode(element) -> Row | null`
  - `elementsFromOverpass(status: number, bodyText: string) -> { elements, osmBase }`; throws `Error` with a reason
  - `nodeQuery(box) -> string` (Overpass QL, `[out:json][timeout:180]`, a bounding box, ALPR plus `highway=speed_camera` nodes, `out body;`)
  - `splitBox(box, rows, cols) -> Box[]`
  - `keepUkRows(rows, countriesPack) -> Row[]`
  - `cameraTotals(rows) -> { alpr: number, speed: number }`
  - `guardMessage(newTotals, oldTotals | null) -> string | null`
  - `encodePack(rows, { osmBase, generatedAt, missingKinds }) -> Pack` and `decodePack(pack) -> Row[]`

- [ ] **Step 1: Record the fixtures.** Run `nodeQuery` for the Bristol box `{south:51.38,west:-2.75,north:51.54,east:-2.45}` and for a Dublin box `{south:53.30,west:-6.35,north:53.40,east:-6.20}`, once each, against the default endpoint, and save the raw JSON bodies. Save the two observed error bodies verbatim: the `overpass.private.coffee` page containing `runtime error: open64: 2 No such file or directory /opt/osm/db`, and the `maps.mail.ru` `504 Gateway Time-out` page. Expected: Bristol has 50 speed and 8 ALPR nodes, give or take OSM edits since 2026-12-04. Record the real counts in the fixture README line of the test file. If Dublin returns zero cameras, widen its box until it holds at least one and note the box used.

- [ ] **Step 2: Write the failing tests** in `src/data/ukCameras.test.mjs`:
  - `rowFromNode maps Bristol fixture nodes`: the count of rows with `alpr` equals the fixture's ALPR count, the count with `speed_fixed` equals its speed count, and every row has finite `lon`/`lat` and a non-empty `kinds`.
  - `a node tagged ALPR and speed_camera keeps both kinds`: built from a real fixture node with those tags if one exists. If none does, assert `rowFromNode` returns `kinds` in order `['alpr','speed_fixed']` for a fixture node, with `highway` added to a copy of its real tags.
  - `elementsFromOverpass rejects error bodies`: the saved 504 body throws (no real remark body could be captured). A status of 504 throws. The Bristol body returns its elements and `osmBase`.
  - `keepUkRows drops Irish cameras`: every Dublin fixture row is dropped, and every Bristol row is kept, using the real `countries.json`.
  - `splitBox covers the UK box without gaps`: 6 boxes for 2 × 3, and their union equals `UK_BOX`.
  - `rows from overlapping tiles dedupe by osmId`: feeding the Bristol elements twice into a map keyed by `osmId` gives the single-feed row count.
  - `guardMessage`: `null` when old is `null`; `null` for `{alpr:100,speed:100}` against the same; a message naming `alpr` for `{alpr:79,speed:100}` against `{alpr:100,speed:100}`.
  - `encodePack round-trips`: `decodePack(encodePack(rows, meta))` deep-equals `rows`, and `pack.fields` deep-equals `PACK_FIELDS`.

- [ ] **Step 3: Run and see them fail.** Run `node --test src/data/ukCameras.test.mjs`. Expected: FAIL, module not found.

- [ ] **Step 4: Implement `src/data/ukCameras.js`.** Map tags exactly as `normalizeAlprNode` does (`manufacturer` falls back to `brand`; `directionDeg` from `camera:direction` then `direction`, mod 360, else `null`; `lastVerified` from `check_date` then `survey:date`). Decode each non-GB feature's `polygons` with `decodeRing(ring, countries.meta.decimals)`.

- [ ] **Step 5: Run and see them pass.** Run `node --test src/data/ukCameras.test.mjs`. Expected: all pass. Then run `npm test`. Expected: green.

- [ ] **Step 6: Hand back.** Summarise the change and give Adil:

```powershell
git add src/data/ukCameras.js src/data/ukCameras.test.mjs src/data/fixtures/uk-cameras
git commit -m "Add UK camera pack logic with recorded Overpass fixtures"
```

### Task 2: Build script and the first pack

**Files:**
- Create: `scripts/build-uk-cameras.mjs`
- Generated: `src/data/local_data/uk_cameras/uk_cameras.json`, `src/data/local_data/uk_cameras/README.md`

**Interfaces:**
- Consumes: everything Task 1 produces.
- Produces: the committed pack file that Task 3 reads, with `missingKinds = ['speed_average','red_light','min_distance']`.

- [ ] **Step 1: Write `scripts/build-uk-cameras.mjs`** following `scripts/build-admin-packs.mjs` style (shebang, `ROOT` from `import.meta.url`). Flags: `--force`, `--fresh` (ignores the tile cache), `--dry-run` (prints totals, writes no pack or README). Backoff on 429 and 504: four tries per endpoint, waiting 10, 30 and 60 s. Wait 5 s between fetched tiles. Each good tile is cached in `.cache/uk-cameras/tiles/` and reused for 24 h. Any tile with no successful answer means exit 1, listing the missing tiles, with no pack or README written. The README lists the default Overpass endpoints (or a fixed phrase when `UK_CAMERAS_OVERPASS` overrides them), the node query, `osmBase`, counts per kind, `missingKinds`, the licence, and the rebuild command `node scripts/build-uk-cameras.mjs`.

- [ ] **Step 2: Dry run.** Run `node scripts/build-uk-cameras.mjs --dry-run`. Expected: about 3,500 speed and 1,400 ALPR cameras, within a few percent of 3,506 and 1,415, finishing in a few minutes. If a tile fails, report the reason to Adil and do not retry in a loop.

- [ ] **Step 3: Real run.** Run `node scripts/build-uk-cameras.mjs`. Expected: the pack and README are written. The pack is about 500 KB (505,602 bytes on 2026-12-04 for 4,922 cameras; ruling in the ledger). Then re-run it at once. Expected: the guard passes, since totals are unchanged.

- [ ] **Step 4: Check the guard on the real pack.** Run with `UK_CAMERAS_OVERPASS` set to an unreachable URL. Expected: exit 1, and the pack file's modified time is unchanged.

- [ ] **Step 5: Hand back.**

```powershell
git add scripts/build-uk-cameras.mjs src/data/local_data/uk_cameras
git commit -m "Build the UK camera pack from OpenStreetMap"
```

### Task 3: UK pack source and combined ALPR source

**Files:**
- Create: `src/layers/alpr/ukPackSource.js`, `src/layers/alpr/ukPackSource.test.mjs`

**Interfaces:**
- Consumes: `decodePack` (Task 1); `loadBundledJson` (`src/data/bundledJson.js`); `validateAlprSnapshot`, `QUERY_LIMIT` (ALPR modules).
- Produces:
  - `createUkPackAlprSource({ loadPack?: () => Promise<Pack>, loadCountries?: () => Promise<CountriesPack> }) -> { recordsIn(box, signal) -> Promise<AlprRecord[]>, centreOutsideForeignCountry(box, signal) -> Promise<boolean>, packDate: () => string | null, attribution }`. Records have `id: 'alpr:<osmId>'`, every `normalizeAlprNode` field, and `packDate` (the pack's `osmBase` date, `YYYY-MM-DD`).
  - `createUkAugmentedAlprSource(tileSource, ukSource) -> { fetch, detailZoom, label, attribution, destroy }`, where `label` is the tile source's translated label (`tileSource.label`). Named apart from open upstream PR #1537's `createCombinedAlprSource`.

- [ ] **Step 1: Write the failing tests**, using the real committed pack and the real `createAlprTileSource` with a `tileFetchImpl` that throws. Views east of -50° never fetch.
  - `Bristol box returns the pack's Bristol ALPR cameras`: the count equals the pack's ALPR rows in the box, `noCoverage` is false, and `validateAlprSnapshot` accepts the result.
  - `a box outside the UK pack area with no ALPR still reports no coverage`: a box over open sea west of Ireland (`{south:53,west:-12,north:53.1,east:-11.9}`) gives `noCoverage: true`.
  - `an unreadable pack leaves the tile source unchanged`: `loadPack` rejects; a Bristol fetch resolves with the tile source's own result, without throwing.
  - `US boxes are unchanged`: reuse the recorded tile fixture from `src/layers/alpr/source.test.mjs`; the combined result's records equal the tile source's records for the same box.
  - `records carry the pack date`: every UK record's `packDate` equals the pack's `osmBase` date.

- [ ] **Step 2: Run and see them fail.** Run `node --test src/layers/alpr/ukPackSource.test.mjs`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/layers/alpr/ukPackSource.js`.** Load the pack once and memoize the promise, resetting it if it rejects. Use attribution `{ name: 'OpenStreetMap', text: '© OpenStreetMap contributors, ODbL', href: 'https://www.openstreetmap.org/copyright' }`. `detailZoom` and `destroy` delegate to the tile source. `fetch` follows the pseudo-code above.

- [ ] **Step 4: Run and see them pass.** Run `node --test src/layers/alpr/ukPackSource.test.mjs`, then `npm test`. Expected: all pass.

- [ ] **Step 5: Hand back.**

```powershell
git add src/layers/alpr/ukPackSource.js src/layers/alpr/ukPackSource.test.mjs
git commit -m "Merge the UK camera pack into the ALPR source"
```

### Task 4: Wire it in, card date and tool wording

**Files:**
- Modify: `src/data/alprCameras.js:6-11`, `src/standalone/layerSources.js:65`, `src/tools/services.js:86`
- Modify: `src/layers/alpr/presentation.js:403-418` (card properties), `src/tools/queries/surveillance.js:24,53-54`
- Test: the existing tests for these files (`src/data/alprCameras.test.mjs`, `src/tools/queries/surveillance.test.mjs`, ALPR presentation tests)

**Interfaces:**
- Consumes: `createUkAugmentedAlprSource`, `createUkPackAlprSource` (Task 3).

- [ ] **Step 1: Update the tests first.** In `surveillance.test.mjs`, the no-coverage summary reads `is outside the US, Canadian and UK camera coverage.` and `coverage` is `'US, Canada and UK'`. Add a presentation test: a record with `packDate: '2026-12-04'` puts `packDate` in the card `properties`, and a record without it does not.

- [ ] **Step 2: Run and see them fail.** Run `npm test`. Expected: those tests fail.

- [ ] **Step 3: Implement.** Wrap `createAlprTileSource(...)` with `createUkAugmentedAlprSource(tile, createUkPackAlprSource())` at all three sites. Add `packDate: record.packDate` to the card `properties`, and label it the way `lastVerified` is labelled ("Pack date"). Change the tool description on line 24 to say "a US, Canadian or UK area".

- [ ] **Step 4: Run the gate.** Run `npm test`, `npm run format:check` and `npm run build`. Expected: all green.

- [ ] **Step 5: Check the real app.** Run `npm run dev`, turn on Mapped ALPR Cameras, and look at:
  - the Bristol box: the pack's Bristol ALPR count shows, and a card shows the UK pack date;
  - Reading: 0 cameras, and no "US and Canada only" message;
  - Denver: US cameras exactly as before.

  Save screenshots under `INTERNAL/` and inspect them.

- [ ] **Step 6: Hand back.**

```powershell
git add src/data/alprCameras.js src/standalone/layerSources.js src/tools/services.js src/layers/alpr/presentation.js src/tools/queries/surveillance.js src/tools/queries/surveillance.test.mjs src/layers/alpr
git commit -m "Show UK ALPR cameras from the OpenStreetMap pack"
```

Branch 1 ends here: run the local gate and the seat rounds, then `npm run test:track`. The PR description says what changed and how it was verified.

---

## Branch 2: `feature/speed-cameras-layer`

Branched from `main` after Branch 1 merges.

### Task 5: Speed camera features in the pack build

**Files:**
- Modify: `src/data/ukCameras.js`, `src/data/ukCameras.test.mjs`, `scripts/build-uk-cameras.mjs`
- Generated: `src/data/local_data/uk_cameras/speed_cameras.geojsonl`

**Interfaces:**
- Produces: `speedFeaturesFromRows(rows, osmBase) -> Feature[]`: one GeoJSON Point per row with any speed kind, `id` = `osmId`, `properties = { name, __gevDetails: [line1, line2], osmId }`.

Exact card copy:
- `name` by kind: `speed_fixed` "Fixed speed camera", `speed_average` "Average speed camera", `red_light` "Red-light camera", `min_distance` "Minimum-distance camera".
- `line1`: the name, plus ` · <maxspeed>` when known. Example: "Fixed speed camera · 30 mph".
- `line2`: the parts that exist, joined by ` · `:
  - `Faces <8-point compass> (<deg>°)`
  - `also reads number plates`, when `kinds` has `alpr`
  - `OSM as of <D Mon YYYY>`

  Example: "Faces E (90°) · OSM as of 4 Dec 2026".

- [ ] **Step 1: Write the failing tests.**
  - `speedFeaturesFromRows`: the feature count equals the Bristol fixture's speed rows; ALPR-only rows give no feature; a fixture speed row with `directionDeg: 90` and `maxspeed: '30 mph'` gives exactly the example lines above; and `directionDeg: null` leaves the `Faces` part out.
- [ ] **Step 2: Run and see them fail.** Run `node --test src/data/ukCameras.test.mjs`. Expected: the new tests fail.
- [ ] **Step 3: Implement**, and have the build script write `speed_cameras.geojsonl`, one feature per line, after the pack.
- [ ] **Step 4: Rebuild and verify.** Run `node scripts/build-uk-cameras.mjs`. Expected: `speed_cameras.geojsonl` has as many lines as the pack has speed rows. Run `npm test`. Expected: green.
- [ ] **Step 5: Hand back.**

```powershell
git add src/data/ukCameras.js src/data/ukCameras.test.mjs scripts/build-uk-cameras.mjs src/data/local_data/uk_cameras
git commit -m "Write UK speed cameras as GeoJSON lines"
```

### Task 6: Speed Cameras layer and its registrations

**Files:**
- Modify: `src/data/infrastructure.js` (one `createLocalGeoJsonLayer` call, plus a URL in `INFRASTRUCTURE_DATA_URLS`)
- Modify: every place that lists `local-dams` as an allowlist entry. Find them with file-search: `rg -n "'local-dams'" src -g '!*.test.*'` (23 hits on 2026-12-04). Add the new id only where the list means "local infrastructure layers".
- Modify: share-link token (`npm run layer-token:next -- local-speed-cameras`, `src/data/layerState.js`, `src/data/layerStateTokenReservations.json`, and the pinned count test), the panel group beside Mapped ALPR Cameras (`src/ui/layerPanel.js:64`), `src/ui/layerNames.js`, the credit in `src/data/dataCredits.js` (next to `dams`, `:539-542`), and `DATA_SOURCES.md`.

**Interfaces:**
- Consumes: `speed_cameras.geojsonl` (Task 5).
- Layer config: `id: 'local-speed-cameras'`, `name: 'Speed Cameras'`, `color: '#ffb020'`, `icon: '◉'`, `source: 'OpenStreetMap UK pack · community-mapped, incomplete'`, `labels: false`.

- [ ] **Step 1: Write the failing tests.** Update the pinned token-count test for one more token. Add `local-speed-cameras` to any registry test that lists every local layer id. Run `npm run layer-token:check -- --base-ref origin/main`. Expected: passes with the new token reserved.
- [ ] **Step 2: Run and see them fail.** Run `npm test`. Expected: the registry and count tests fail.
- [ ] **Step 3: Implement the registrations.** Add one `DATA_SOURCES.md` entry: OpenStreetMap `highway=speed_camera` via the UK pack, ODbL, rebuilt with `node scripts/build-uk-cameras.mjs`, community-mapped and incomplete, average-speed and red-light coming later.
- [ ] **Step 4: Run the gate.** Run `npm test`, `npm run format:check`, `npm run build` and `npm run layer-token:check -- --base-ref origin/main`. Expected: all green.
- [ ] **Step 5: Check the real app.** Run `npm run dev` and turn on Speed Cameras. Check:
  - Bristol shows about 50 cameras, and Reading about 54.
  - A card shows the exact copy from Task 5.
  - The OSM credit appears while the layer is on.
  - A share link that includes the layer reopens with the layer on.

  Save screenshots under `INTERNAL/` and inspect them.
- [ ] **Step 6: Hand back.**

```powershell
git add src DATA_SOURCES.md
git commit -m "Add the Speed Cameras layer for the UK"
```

Branch 2 ends here: run the local gate and the seat rounds, then `npm run test:track`.

---

## Branch 4 (later): `feature/uk-operator-cameras`

Live camera images pulled straight from the operators into the app's existing camera catalogue (`server/providers/cctv/catalog.js`, the way TfL is wired). The app is for Adil's personal, non-redistributed use, and each card credits its operator ("© National Highways", Crown copyright). Plan it in detail after researching each endpoint from the operator's own documentation (read under the web-trust-policy skill); do not copy openhighways' code, which has no licence.

Sources, in order:
1. National Highways (England motorways and major A-roads; M4, M5 and M32 around Bristol, M4 at Reading).
2. Nottingham City Council and Tyne & Wear UTMC (Open Government Licence, keyless).
3. Traffic Wales and TrafficWatch NI, after checking how their public pages serve images and their terms.
4. Councils with public camera pages: Durham, Derbyshire, Birmingham, Devon, Southend, checking each site's terms.
5. CCTV location layers (locations only, no images): OpenStreetMap `man_made=surveillance` across the UK (about 16,000 nodes in Great Britain), and council location datasets where the licence allows reuse (Bristol's CCTV map and 2013 dataset, Nottingham, Sheffield, Barnet enforcement cameras). Check each council dataset's licence before using it.

Out of scope: Traffic Scotland (registration required), trafficcameras.uk (its terms ban scraping), live images from Bristol council CCTV (not public), and any direct or exposed-stream access to council systems.

## Branch 3 (later): `feature/speed-camera-enforcement`

Start only when a real UK enforcement-relation response can be recorded as a fixture. Both attempts on 2026-12-04 returned 504. Scope: an optional relation pass (`type=enforcement`, `enforcement` in `maxspeed|average_speed|traffic_signals|mindistance`, with `device` members). It refines a row's speed kind and never removes `alpr`, then clears `missingKinds`, updates the Speed Cameras source text, and adds the new kinds to the card copy. Plan it in detail when the fixture exists.
