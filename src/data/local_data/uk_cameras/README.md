# UK camera pack

ALPR and fixed speed cameras in Great Britain and Northern Ireland, read from OpenStreetMap nodes. The ALPR layer reads UK cameras from this file instead of querying Overpass on every view.

- File: `uk_cameras.json` (rows are arrays in the order of its `fields` header)
- Overpass endpoints, tried in order: https://maps.mail.ru/osm/tools/overpass/api/interpreter
- OSM data timestamp (`osmBase`): 2026-12-04T19:32:18Z (the oldest of the tiles used, cached or fetched, so the pack never claims to be fresher than its oldest part)
- Generated: 2026-12-04T20:10:20.067Z
- Licence: ODbL 1.0, © OpenStreetMap contributors. See https://www.openstreetmap.org/copyright
- Rebuild: `node scripts/build-uk-cameras.mjs` (`--force` overrides the 20% drop guard, `--dry-run` writes no pack or README)

## Node query

```
[out:json][timeout:180];(node["man_made"="surveillance"]["surveillance:type"~"(^|;)\s*ALPR\s*(;|$)",i](<south>,<west>,<north>,<east>);node["highway"="speed_camera"](<south>,<west>,<north>,<east>););out body;
```

The box is split into 4 x 6 tiles inside {"south":49.8,"west":-8.7,"north":60.9,"east":1.8}. Rows are deduplicated by OSM id, rows inside any non-UK country outline (for example Ireland, the Isle of Man or France) are dropped using the Natural Earth country outlines, and rows are sorted by OSM id.

## Counts

- speed_fixed: 3507
- alpr: 1417
- ALPR rows: 1417
- Speed rows: 3507

A node tagged both ALPR and speed camera counts under both kinds.

## Not yet included

`missingKinds`: speed_average, red_light, min_distance. Average-speed, red-light and minimum-distance cameras are not yet included.

## Limits

- Foreign coastal cameras outside the simplified Natural Earth coastline (tolerance 0.005–0.02°) can stay in the UK pack.
- NI cameras within about 1–2 km of the Irish border may be dropped where the simplified IE outline overlaps NI (about 47 km²).
- Isle of Man cameras are excluded: Natural Earth keeps it as its own country, outside the UK.
- Community-mapped and incomplete: OSM holds a fraction of real UK cameras (about 1,400 ALPR against roughly 12,000 fixed ANPR camera sets reported by the Home Office).
