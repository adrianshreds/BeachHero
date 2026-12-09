# Surf spot reference catalogue

Reference data only. It is not BeachHero app or user data: nothing here is in the database, no clip,
check-in, Shaka or upload can point at a spot, and the app only reads `cr-pacific.json` to draw neutral
markers and a list on the home map ("No BeachHero clips here yet"). The five beaches with clips stay in
`public.beaches` and `src/lib/beach-geography.ts`.

## Licence and attribution

`cr-pacific.json` is a derivative database of OpenStreetMap data and is available under the
[Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/) (ODbL). Attribution:
"© OpenStreetMap contributors" ([copyright](https://www.openstreetmap.org/copyright)), shown on the home map
next to the markers and in the list, with a download link to this file (ODbL 4.6). Share-alike: if you adapt
this file, publish the adapted file under the ODbL too. The code in `tools/` is ordinary repository code.

Two spots (`method: "shore-of-ref"`, Punta Barigona and Punta Dominical) are placed from a
[GeoNames](https://www.geonames.org/) point, licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
Each keeps the GeoNames record in `geonames`, and its preview on the home map credits "GeoNames (CC BY 4.0)"
with a link to the record.

## Version 2: the spots on the list BeachHero was given

- **Area:** Costa Rica, Pacific coast (Guanacaste and Puntarenas), plus one listed spot just across the border:
  Punta Burica, in Panama (`country: "PA"`, Barú district, Chiriquí province). The home map says Panama for it
  and never calls it Costa Rica; every other spot has no `country` and is in Costa Rica.
- **Selection:** the 62 spots on the list Adrian supplied (`tools/catalogue-spots.json`, in his order). The
  label on that list (`listed` in the input) is the naming input. Each entry says in `name_source` what
  independently backs the shown name, from open or official geographic sources only:
  - `osm`: an OpenStreetMap feature with that name (element ids in `evidence`);
  - `official`: an official source (ICT atlas, SINAC, Garabito council minutes) uses the name;
  - `geonames`: a GeoNames record uses the name (Punta Dominical, Punta Burica);
  - `partial`: the place is backed but the label adds a descriptor ("Jetty", "South", "Rivermouth"), translates
    it (Witches Rock for Roca Bruja, Drake's Bay for Bahía Drake) or spells it differently (Punta Barigona for
    GeoNames Punta Barrigona, Cedros for OSM Playa Cedro);
  - `none`: no open or official source found uses the label (Ollie's Point, Hog Hole, Eclipse). The
    label stays as supplied and is flagged here; the point itself is still backed by the geography in `evidence`.
  Where the shown name differs from the supplied label, the entry keeps `listed` (one case: "Mal Pies" is shown as
  Mal Pais, the OSM hamlet Mal País n1212835121 and Playa Malpaís).
- **No third-party spot service.** No URL, ID, breadcrumb, label table, coordinate, map, forecast or text from a
  surf-forecast service is in this file, the runtime or `tools/`. Surf guides were read only to identify a place,
  never for coordinates; every point is on OpenStreetMap or GeoNames geometry.
- **55 spots** (`spots`), north to south:
  - `provenance: "v1"` (16): kept from version 1 unchanged (id, point, OSM element and version, ICT atlas
    reference); `osm_name` keeps the OSM name. Their coordinates come from the version 1 extract (`sources` id
    `osm-v1`).
  - `provenance: "added"` (39): placed from the current extract (`sources` id `osm`) by `method`:
    - `beach`: the vertex of the OSM beach outline nearest its mean vertex, on the mapped sand (Caldera Jetty
      uses the unnamed beach that official documents call Playa El Hoyo, with an explicit `approximate`).
    - `node`: the OSM node itself (a named beach or point, or a coastline vertex on a named headland). Punta
      Burica's node (the cape Punta de Burica, n7567875499) is read from the Geofabrik Panama extract (`sources` id
      `osm-panama`), because the Costa Rica extract stops at the border; its district and province are given in
      the input with their source (`admin_source`), and the build checks the point is outside every Costa Rican
      province.
    - `river-mouth`: the point of the OSM coastline nearest the river's last node (OSM draws rivers in the
      direction of flow); `river_end_to_coast_m` gives that gap.
    - `structure`: the vertex of an unnamed OSM breakwater nearest its mean vertex (Quepos Jetty).
    - `shore-facing`: the mainland coastline nearest the islet (Witches Rock: Roca Bruja, its own coastline
      excluded); `shore_to_feature_m` gives the distance.
    - `shore-of-node`: the OSM coastline nearest a named OSM node that is near, not on, the shore
      (`node_to_coast_m`). Playa El Rey (place Rey) and Punta Río Claro (place Punta Rio Claro).
    - `shore-of-ref`: the OSM coastline way in `osm` nearest a GeoNames point (`geonames`, `ref_to_coast_m`).
  - `note` explains a choice where the identity needs it (other places with the same name, OSM using another
    name, medium-confidence matches).
- **Precision** (`precision`, shown in each spot's preview on the home map):
  - `feature` (8): at the named point, river mouth, breakwater or islet;
  - `beach` (38): somewhere on the mapped sand of the named beach; the break can be anywhere along it. Playa El
    Rey is a 14 km beach, so its point can be several km from the break; Marbella is the beach node Playa
    Frijolar, a beach-level match;
  - `approximate` (9): on the coastline near a named place or reference point, break not confirmed: Quepos Jetty
    (marina, arm not confirmed), Punta Barigona, Punta Dominical, Punta Río Claro, Eclipse, Roca Loca (the
    Punta Guapinol headland, with Perro Fino or El Gato nearby), Hog Hole (the Cabo Matapalo cape, 1.4 km from
    Matapalo on Playa Matapalo; one guide treats the two names as one break) and Punta Burica (a border-area
    marker at the cape, in Panama) and Caldera Jetty (Playa El Hoyo, the beach south of the Puerto Caldera
    breakwater root; guides disagree on the exact peak).
  None is a surveyed peak.
- **No duplicates of clip beaches.** Tamarindo, Santa Teresa, Dominical, Pavones and Playa Chaman (id `uvita`)
  are in `linked_beaches` and are never repeated as spots.
- **2 unresolved** (`unresolved`, not drawn): Quepos Bombie (no source names or places the reef) and Drake's Bay (area only: no single break). Each lists the reason and
  any OSM candidates.
- `requested` (62) = spots + linked beaches + unresolved; the unit test checks each supplied label appears once.
- Version 1 spots that the selection does not name are no longer drawn. Version 1 (ICT atlas + OSM, 36 spots)
  is in git history before this change; its rebuild steps below still apply to the `osm-v1` and `ict` data.

## Sources

| Source | Used for | Copy checked |
|---|---|---|
| OpenStreetMap, Geofabrik extract [costa-rica-latest.osm.pbf](https://download.geofabrik.de/central-america/costa-rica.html), replication 2026-12-08T21:21Z | Coordinates of added spots; canton and province (OSM admin boundaries 6 and 4); name evidence | sha256 in `sources` id `osm` |
| OpenStreetMap, Geofabrik extract, replication 2026-12-07T21:21Z | Coordinates of v1 spots, unchanged | sha256 in `sources` id `osm-v1` |
| OpenStreetMap, Geofabrik extract [panama-latest.osm.pbf](https://download.geofabrik.de/central-america/panama.html), replication 2026-12-08T21:21:32Z | Punta Burica only: the cape point, and its district and province (Limones r8416932, Barú r8389496, Chiriquí r5740681) | sha256 in `sources` id `osm-panama` |
| ICT and Universidad Nacional, [Atlas de Playas de Costa Rica](https://ict.go.cr/en/documents/atlas-de-playas/2558-atlas-de-playas-costa-rica-1/file.html) (2024, maps from 2018) | v1 spots: cross-check that surf is practised there; name evidence. No coordinates or text. | sha256 in `sources` id `ict` |
| SINAC, Parque Nacional Marino Ballena public-use brochure (2015) | `uvita` only: surf on "Playa Colonia o Chamán" | sha256 in `sources` id `sinac` |
| [GeoNames](https://www.geonames.org/) records [3623904](https://www.geonames.org/3623904/punta-dominical.html) and 12261314, CC BY 4.0 | Punta Dominical and Punta Barigona reference points (then moved to the OSM coastline); name evidence | link in `geonames` |
| GeoNames record [3624581](https://www.geonames.org/3624581/punta-burica.html), CC BY 4.0 | Punta Burica: name, and cape in Chiriquí Province, Panama (0.3 km from the OSM cape). No coordinates used. | id in `name_source` and `admin_source` |
| Municipalidad de Garabito, minutes of the ordinary council session of 15 May 2019, p. 12 | Roca Loca: the municipality uses Playa Roca Loca. No coordinates. | link in `sources` id `garabito-actas` |
| ICT, Plan de Uso del Suelo, Puntarenas e Islas del Golfo (2007), p. 98 | Tivives: the beach is at the Río Jesús María mouth. No coordinates. | sha256 in `sources` id `ict-plan-puntarenas` |
| SINAC, Estudios para preparar los carteles de los servicios no esenciales en varias ASP, p. 211 | Playa El Rey: about 14 km between the Naranjo and Savegre mouths. No coordinates. | read in a browser (the site's certificate chain fails in curl); link in `sources` |
| ICT, Programa de Gestión Integral de Destinos, CDT Bahía Drake, p. 16 (figure 4) | Punta Río Claro: a point on the Drake Bay coast, not Sirena. No coordinates. | sha256 in `sources` id `ict-drake` |
| Instituto Geográfico Nacional, Aviso 2019-002, Punta Guapinol public-zone delimitation, La Gaceta 69 (2019) | Roca Loca: the Punta Guapinol headland south of Playa Jaco. No coordinates copied. | sha256 in `sources` id `ign-guapinol` |
| INCOP, Informe de factibilidad, Puerto Caldera (2024), p. 20 | Caldera Jetty: surfers at Playa El Hoyo, by a spring near the port. The spring is not used as a point. | sha256 in `sources` id `incop-caldera` |
| ICT, Guía de Puntarenas (2024), p. 26 | Caldera Jetty: Playa El Hoyo, a surf beach in the Caldera sector reached on foot from the port dock. No coordinates. | sha256 in `sources` id `ict-guia-puntarenas` |
| MarViva, Ordenamiento Espacial Marino, Proyecto Piloto Cabo Matapalo-Punta Burica (2014), figures 17 and 37 | Eclipse: Las Peñas on the coast between Punta Banco and Punta Burica. Hog Hole and Punta Burica: surf at Cabo Matapalo and occasionally at Punta Burica (p. 41). No coordinates. | sha256 in `sources` id `marviva-burica` |

## Rebuilding version 2

Python 3 with `osmium` and `shapely`. Scratch files stay outside the repository.

1. Download the Geofabrik Costa Rica and Panama extracts, and build `provinces.json` and `cantons.json` with
   `admin.py <pbf> provinces.json 4` and `admin.py <pbf> cantons.json 6`.
2. Save the version 1 file: `git show <v1 commit>:apps/web/src/data/surf-spots/cr-pacific.json > v1.json`.
3. `catalogue_select.py <pbf> tools/catalogue-spots.json v1.json provinces.json cantons.json src/data/surf-spots/cr-pacific.json "<extract label>" <panama pbf> "<panama extract label>"`.

To change the selection, edit `tools/catalogue-spots.json` (supplied label, shown name with its open or
official evidence, `kind`, `method`, OSM element and, where needed, `precision`), rebuild, and run `npm test`
(`scripts/surf-spots.test.mts` checks the file's rules).

## Rebuilding version 1 (ICT atlas + OSM)

Python 3 with `osmium`, `pymupdf`, `opencv-python-headless`, `numpy`, `pyproj`, `shapely`. Scratch files go in
`$SPOTS_WORK-dl`, `-osm` and `-cat` (default `/tmp/hero7`).

1. Download the Geofabrik extract to `$SPOTS_WORK-dl/costa-rica.osm.pbf`, the atlas to `-dl/ict/atlas.pdf`
   and the SINAC brochure to `-dl/sinac/brochure.pdf`.
2. `extract.py <pbf> $SPOTS_WORK-osm/cr-surf-beach.json`, `rels.py <pbf> $SPOTS_WORK-osm/cr-beach-rels.json`,
   `admin.py <pbf> $SPOTS_WORK-osm/provinces.json 4` and `admin.py <pbf> $SPOTS_WORK-osm/cantons.json 6`.
3. `ict_surf.py <atlas.pdf> $SPOTS_WORK-cat/ict-surf.json`: finds the surf symbol on each Pacific use map and
   georeferences it from the map's CRTM05 grid (EPSG:5367).
4. Check every hit's label by eye with `sheet.py`; corrections are the `FIX` table in `match.py`.
5. `match.py`, then `build_catalogue.py <v1 output>`.
