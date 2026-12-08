# Surf spot reference catalogue

Reference data only. It is not BeachHero app or user data: nothing here is in the database, no clip,
check-in, Shaka or upload can point at a spot, and the app only reads `cr-pacific.json` to draw neutral
markers and a list on the home map ("No BeachHero clips here yet"). The five beaches with clips stay in
`public.beaches` and `src/lib/beach-geography.ts`.

## Licence and attribution

`cr-pacific.json` is a derivative database of OpenStreetMap data and is available under the
[Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/) (ODbL). Attribution:
"© OpenStreetMap contributors" ([copyright](https://www.openstreetmap.org/copyright)), shown on the home map
next to the markers and in the list. Share-alike: if you adapt this file, publish the adapted file under
the ODbL too. The code in `tools/` is ordinary repository code.

## What it covers, and what it does not

- **Area:** Costa Rica, Pacific coast (Guanacaste and Puntarenas). First coverage area only.
- **Rule:** a beach is listed when the ICT/UNA *Atlas de Playas de Costa Rica* puts its surf symbol at a
  named beach **and** OpenStreetMap maps a beach (`natural=beach`) of that name near the symbol (same name
  within 4 km, or the atlas name as a whole word of the OSM name within 800 m).
- **36 spots** (`spots`), north to south. Each has its OSM element (type, id, version) and the atlas map and
  page that mark surf there (`ict`); `ict_name` gives the atlas spelling where it differs.
- **Point:** the vertex of that OSM beach nearest the atlas symbol, so it is on the mapped sand. Beach level,
  not a surveyed break: read it as "this beach", not "the peak".
- **Not complete.** Reefs, points and breaks the atlas does not mark, or OSM does not name, are missing. No
  claim of parity with any commercial surf service. 19 atlas surf symbols could not be tied to a named OSM
  beach and are listed in `unresolved` with the reason, not guessed.
- **No duplicates of clip beaches.** Beaches that already have a BeachHero pin are in `linked_beaches`
  (Tamarindo, Santa Teresa, Dominical, Pavones, and Playa Chamon with id `uvita`), with their aliases, and are
  never repeated as spots. Four atlas labels near Pavones (Río Claro, Chocoaco, La Piña, Rancho del Mar) have
  no OSM beach and are covered by the Pavones pin.

## Sources

| Source | Used for | Copy checked |
|---|---|---|
| OpenStreetMap, Geofabrik extract [costa-rica-latest.osm.pbf](https://download.geofabrik.de/central-america/costa-rica.html), replication 2026-12-07T21:21Z | Every coordinate and spot name; canton and province (OSM admin boundaries 6 and 4) | sha256 in `sources[0]` |
| ICT and Universidad Nacional, [Atlas de Playas de Costa Rica](https://ict.go.cr/en/documents/atlas-de-playas/2558-atlas-de-playas-costa-rica-1/file.html) (2024, maps from 2018), Pacific use maps | Cross-check that surf is practised at the beach. No coordinates or text from the atlas are in the catalogue. | sha256 in `sources[1]` |
| SINAC, Parque Nacional Marino Ballena public-use brochure (2015) | Playa Chamon (`uvita`) only: surf on "Playa Colonia o Chamán" | sha256 in `sources[2]` |

No data from commercial surf services (sites, apps or their APIs) was used.

## Rebuilding

Python 3 with `osmium`, `pymupdf`, `opencv-python-headless`, `numpy`, `pyproj`, `shapely`. Scratch files go in
`$SPOTS_WORK-dl`, `-osm` and `-cat` (default `/tmp/hero7`); none of them belong in the repository.

1. Download the Geofabrik extract to `$SPOTS_WORK-dl/costa-rica.osm.pbf`, the atlas to `-dl/ict/atlas.pdf`
   and the SINAC brochure to `-dl/sinac/brochure.pdf`.
2. `extract.py <pbf> $SPOTS_WORK-osm/cr-surf-beach.json` (beaches as nodes and ways),
   `rels.py <pbf> $SPOTS_WORK-osm/cr-beach-rels.json` (beach relations with their geometry),
   `admin.py <pbf> $SPOTS_WORK-osm/provinces.json 4` and `admin.py <pbf> $SPOTS_WORK-osm/cantons.json 6`.
3. `ict_surf.py <atlas.pdf> $SPOTS_WORK-cat/ict-surf.json`: finds the surf symbol on each Pacific use map
   (template from the page's own legend) and georeferences it from the map's CRTM05 grid (EPSG:5367).
4. Check every hit's label by eye with `sheet.py`; corrections are the `FIX` table in `match.py`.
5. `match.py`, then `build_catalogue.py src/data/surf-spots/cr-pacific.json`.

Then run `npm test` (`scripts/surf-spots.test.mts` checks the file's rules).
