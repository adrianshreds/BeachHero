import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { BEACH_PLACES } from "../src/lib/beach-geography.ts";
import { LANDING_BEACH_IDS } from "../src/lib/landing-beach.ts";
import { clusterSpots, SURF_SPOT_CATALOGUE_URL, SURF_SPOTS, surfSpotCatalogueText } from "../src/lib/maps/surf-spots.ts";

const catalogue = JSON.parse(readFileSync(new URL("../src/data/surf-spots/cr-pacific.json", import.meta.url), "utf8"));
const metres = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
  Math.hypot((a.lat - b.lat) * 111_320, (a.lng - b.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180));
const fold = (name: string) => name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/^playa\s+/, "").trim();

const requested = JSON.parse(readFileSync(new URL("../src/data/surf-spots/tools/catalogue-spots.json", import.meta.url), "utf8"));
const entries = () => [...catalogue.spots, ...catalogue.linked_beaches, ...catalogue.unresolved];
const BASES = ["osm", "official", "geonames", "partial", "none"];
const PRECISIONS = ["feature", "beach", "approximate"];

test("the surf spot catalogue: every point traceable to OpenStreetMap, every name backed by open or official sources, on the Pacific side", () => {
  assert.equal(catalogue.version, 2);
  assert.equal(catalogue.count, catalogue.spots.length);
  assert.equal(SURF_SPOTS.length, catalogue.spots.length);
  for (const id of ["osm", "osm-v1", "osm-panama"]) {
    const osm = catalogue.sources.find((source: { id: string }) => source.id === id);
    assert.equal(osm.licence, "ODbL 1.0");
    assert.equal(osm.text, "© OpenStreetMap contributors");
    assert.match(osm.extract_sha256, /^[0-9a-f]{64}$/);
  }
  assert.equal(catalogue.sources.find((source: { id: string }) => source.id === "geonames").licence, "CC BY 4.0");
  const ids = new Set<string>();
  for (const spot of catalogue.spots) {
    assert.ok(!ids.has(spot.id), `${spot.id}: id used once`);
    ids.add(spot.id);
    assert.match(spot.id, /^[a-z0-9-]+-[nwr]\d+$/, `${spot.id}: id ends with its OSM element`);
    assert.equal(spot.id.slice(spot.id.lastIndexOf("-") + 1), `${spot.osm.type[0]}${spot.osm.id}`);
    assert.ok(["node", "way", "relation"].includes(spot.osm.type) && Number.isInteger(spot.osm.version), `${spot.id}: OSM element and version`);
    assert.ok(PRECISIONS.includes(spot.precision), `${spot.id}: precision`);
    assert.equal(SURF_SPOTS.find(({ id }) => id === spot.id)?.precision, spot.precision, `${spot.id}: precision reaches the runtime`);
    if (spot.provenance === "v1") {
      // Kept from catalogue v1 unchanged: its point, OSM element and atlas surf mark.
      assert.equal(spot.method, "v1-beach");
      assert.ok(spot.ict.length > 0 && spot.ict.every((ref: { map: string; page: number }) => /^\d+P$/.test(ref.map) && ref.page > 0), `${spot.id}: atlas surf mark`);
    } else {
      assert.equal(spot.provenance, "added", `${spot.id}: provenance`);
      assert.ok(["beach", "node", "river-mouth", "structure", "shore-facing", "shore-of-node", "shore-of-ref"].includes(spot.method), `${spot.id}: method`);
      assert.equal(spot.ict, undefined, `${spot.id}: no atlas mark claimed`);
      if (spot.method === "shore-of-node") assert.ok(spot.node_to_coast_m < 1500 && spot.osm.type === "node", `${spot.id}: on the shore next to its OSM node`);
      if (spot.method === "shore-of-ref") {
        // The reference point is GeoNames (CC BY 4.0, credited in the spot's preview); the point is on the OSM coastline way.
        assert.match(spot.geonames.url, /^https:\/\/www\.geonames\.org\/\d+\//, `${spot.id}: GeoNames record`);
        assert.ok(spot.ref_to_coast_m < 500 && spot.osm.type === "way" && spot.coastline_way === spot.osm.id, `${spot.id}: on the coastline next to the GeoNames point`);
        assert.equal(SURF_SPOTS.find(({ id }) => id === spot.id)?.geonames, spot.geonames.url);
        assert.equal(spot.precision, "approximate", `${spot.id}: only as exact as its reference`);
      } else assert.equal(spot.geonames, undefined, `${spot.id}: no GeoNames reference`);
      if (spot.method === "shore-of-node") assert.notEqual(spot.precision, "feature", `${spot.id}: not at the feature`);
    }
    assert.ok(spot.area.length > 1, `${spot.id}: canton`);
    if (spot.country !== undefined) {
      // The one spot across the border (Punta Burica): Panamanian district and province, with their source.
      assert.equal(spot.country, "PA", `${spot.id}: only Panama`);
      assert.equal(SURF_SPOTS.find(({ id }) => id === spot.id)?.country, "PA", `${spot.id}: country reaches the runtime`);
      assert.match(spot.admin_source, /^In Panama, not Costa Rica: .*Barú district \(r8389496\).*Chiriquí province \(r5740681\)/);
      continue;
    }
    assert.equal(SURF_SPOTS.find(({ id }) => id === spot.id)?.country, undefined, `${spot.id}: in Costa Rica`);
    // Costa Rica's Pacific provinces (Limón is the Caribbean side), inside the country's Pacific box.
    assert.ok(["Guanacaste", "Puntarenas"].includes(spot.province), `${spot.id}: Pacific province`);
    assert.ok(spot.lat > 8 && spot.lat < 11.3 && spot.lng > -86 && spot.lng < -82.9, `${spot.id}: in the Costa Rica Pacific box`);
  }
  // Each name says what independently backs it; a label no open source uses is flagged as "none", not hidden.
  for (const entry of entries()) {
    assert.ok(BASES.includes(entry.name_source?.basis), `${entry.name}: name basis`);
    assert.ok(entry.name_source.evidence.length > 20, `${entry.name}: name evidence`);
    if (entry.listed !== undefined) assert.notEqual(entry.listed, entry.name, `${entry.name}: listed only when it differs`);
  }
  assert.deepEqual(entries().filter(({ name_source }) => name_source.basis === "none").map(({ name }) => name).sort(),
    ["Eclipse", "Hog Hole", "Ollie's Point"]);
  // One marker per place and per name: no two spots share a label or sit within 500 m of each other.
  assert.equal(new Set(SURF_SPOTS.map(({ name }) => fold(name))).size, SURF_SPOTS.length);
  for (const [i, a] of SURF_SPOTS.entries()) {
    for (const b of SURF_SPOTS.slice(i + 1)) assert.ok(metres(a.position, b.position) > 500, `${a.id} and ${b.id} are apart`);
  }
});

test("publication-safe: no third-party spot service in the public file, the runtime or the generator inputs", () => {
  const tools = new URL("../src/data/surf-spots/tools/", import.meta.url);
  const files = [
    new URL("../src/data/surf-spots/cr-pacific.json", import.meta.url),
    new URL("../src/data/surf-spots/README.md", import.meta.url),
    new URL("../src/lib/maps/surf-spots.ts", import.meta.url),
    new URL("../src/lib/i18n/messages.ts", import.meta.url),
    new URL("../src/components/landing-beach-map.tsx", import.meta.url),
    ...readdirSync(tools).map((name) => new URL(name, tools)),
  ];
  for (const file of files) assert.doesNotMatch(readFileSync(file, "utf8"), /surfline|surf-report\/|(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])/i, `${file.pathname}`);
  for (const entry of entries()) assert.ok(!("surfline" in entry) && !("url" in entry) && !("region" in entry), `${entry.name}: no collected page data`);
  for (const spot of requested.spots) assert.ok(!("url" in spot) && !("region" in spot), `${spot.listed}: no collected page data`);
});

test("every supplied spot is covered once: drawn, linked to a clip beach, or listed as unresolved", () => {
  assert.equal(requested.spots.length, 62);
  assert.equal(catalogue.requested, 62);
  const label = (entry: { name: string; listed?: string }) => entry.listed ?? entry.name;
  const all = entries().map(label);
  assert.equal(all.length, 62);
  assert.equal(new Set(all).size, 62, "each supplied label once");
  assert.deepEqual([...all].sort(), requested.spots.map(({ listed }: { listed: string }) => listed).sort());
  assert.equal(catalogue.spots.length, 55);
  assert.equal(catalogue.linked_beaches.length, 5);
  // The one shown name that differs from the supplied label, backed by OSM.
  assert.deepEqual(entries().filter(({ listed }) => listed).map(({ listed, name }) => [listed, name]), [["Mal Pies", "Mal Pais"]]);
  for (const item of catalogue.unresolved) {
    assert.ok(item.reason.length > 20, `${item.name}: reason`);
    assert.equal(item.lat, undefined, `${item.name}: not placed`);
  }
  assert.deepEqual(catalogue.unresolved.map(({ name }: { name: string }) => name),
    ["Quepos Bombie", "Drake's Bay"]);
  assert.equal(catalogue.unresolved.find(({ name }: { name: string }) => name === "Drake's Bay").precision, "area");
  // Spots the request does not name are no longer drawn (catalogue v1 had them).
  for (const gone of ["playa-naranjo-n5612804699", "playa-espadilla-w25440208", "playa-esterillos-este-w320579796", "playa-hermosa-w113048698"]) {
    assert.ok(!SURF_SPOTS.some(({ id }) => id === gone), `${gone} dropped`);
  }
});

test("similar names stay separate places, and each pin is where the sources put it", () => {
  const at = (name: string) => SURF_SPOTS.find((spot) => spot.name === name)!;
  // Punta Rio Claro is the Drake Bay point, not the Sirena cape of the same name next to Rio Claro Rivermouth.
  assert.ok(metres(at("Punta Río Claro").position, at("Rio Claro Rivermouth").position) > 20_000);
  assert.ok(metres(at("Punta Dominical").position, at("Dominicalito").position) > 1_000);
  assert.ok(metres(at("Punta Dominical").position, BEACH_PLACES.dominical.position) > 1_000);
  // Manuel Antonio is on Playa Espadilla (OSM way 25440208), apart from Playitas.
  assert.equal(at("Manuel Antonio").id, "manuel-antonio-w25440208");
  assert.ok(metres(at("Manuel Antonio").position, at("Playitas").position) > 1_000);
  // Roca Loca is the Punta Guapinol headland south of Playa Jaco, its own marker; a headland reference, so approximate.
  assert.equal(at("Roca Loca").precision, "approximate");
  assert.equal(catalogue.spots.find(({ name }: { name: string }) => name === "Roca Loca").name_source.basis, "official");
  assert.ok(metres(at("Roca Loca").position, at("Playa Jaco").position) > 1_000 && at("Roca Loca").position.lat < at("Playa Jaco").position.lat);
  // Hog Hole is a cape-level marker at the tip of Cabo Matapalo, apart from Matapalo on Playa Matapalo.
  assert.equal(at("Hog Hole").id, "hog-hole-n1745562386");
  assert.equal(at("Hog Hole").precision, "approximate");
  assert.ok(metres(at("Hog Hole").position, at("Matapalo").position) > 1_000);
  // Caldera Jetty is Playa El Hoyo (INCOP, ICT): the beach running south from the root of the Puerto Caldera breakwater
  // (9.9134 N), north of the spring INCOP records at its south end (9.9067 N); not the Mata de Limon river mouth to the north.
  assert.equal(at("Caldera Jetty").id, "caldera-jetty-w99658979");
  assert.deepEqual([at("Caldera Jetty").area, at("Caldera Jetty").precision], ["Esparza", "approximate"]);
  assert.ok(at("Caldera Jetty").position.lat > 9.9067 && at("Caldera Jetty").position.lat < 9.9134);
  for (const name of ["Boca Barranca", "Tivives"]) assert.ok(metres(at("Caldera Jetty").position, at(name).position) > 4_000, name);
  // Eclipse lies between Punta Banco and the Panama border, on the Costa Rican side.
  assert.ok(at("Eclipse").position.lat < at("Punta Banco").position.lat && at("Eclipse").position.lng > at("Punta Banco").position.lng);
  // Only Punta Burica is past the border (east of the Mojón Punta Burica marker, -82.903), and it is labelled Panama.
  assert.deepEqual(SURF_SPOTS.filter((spot) => spot.position.lng > -82.94).map(({ id }) => id), ["punta-burica-n7567875499"]);
  assert.deepEqual(SURF_SPOTS.filter((spot) => spot.country).map(({ id }) => id), ["punta-burica-n7567875499"]);
  assert.deepEqual([at("Punta Burica").area, at("Punta Burica").province, at("Punta Burica").precision], ["Barú", "Chiriquí", "approximate"]);
  assert.ok(at("Punta Burica").position.lng > -82.903);
  // Beach- or area-level markers say so.
  for (const name of ["Playa El Rey", "Marbella"]) assert.equal(at(name).precision, "beach", name);
  for (const name of ["Quepos Jetty", "Punta Río Claro", "Punta Dominical", "Punta Barigona", "Roca Loca", "Hog Hole", "Punta Burica", "Caldera Jetty"]) assert.equal(at(name).precision, "approximate", name);
});

test("no clip beach is repeated as a spot: each is linked once, and no spot with its name is near its pin", () => {
  const linked = catalogue.linked_beaches.map(({ beach }: { beach: string }) => beach);
  assert.deepEqual([...linked].sort(), [...LANDING_BEACH_IDS].sort());
  const uvita = catalogue.linked_beaches.find(({ beach }: { beach: string }) => beach === "uvita");
  assert.ok(uvita.aliases.includes("Playa Uvita") && uvita.aliases.includes("Playa Chamán"), "Playa Chaman keeps its older and park names as aliases");
  for (const id of LANDING_BEACH_IDS) {
    const names = new Set([fold(id.replace("-", " ")), ...catalogue.linked_beaches.find(({ beach }: { beach: string }) => beach === id).aliases.map(fold)]);
    for (const spot of SURF_SPOTS) {
      assert.ok(!(names.has(fold(spot.name)) && metres(spot.position, BEACH_PLACES[id].position) < 5_000), `${spot.id} repeats ${id}`);
      assert.ok(metres(spot.position, BEACH_PLACES[id].position) > 1_000, `${spot.id} is more than 1 km from the ${id} pin`);
    }
  }
});

test("the catalogue stays reference data: no database migration or seed mentions it", () => {
  const db = new URL("../../../db/", import.meta.url);
  const files = [...readdirSync(new URL("migrations/", db)).map((name) => new URL(`migrations/${name}`, db)), new URL("seed.sql", db)];
  for (const file of files) {
    const sql = readFileSync(file, "utf8");
    assert.ok(!/surf_spot|cr-pacific/i.test(sql), `${file.pathname} does not store catalogue spots`);
    for (const spot of SURF_SPOTS.slice(0, 5)) assert.ok(!sql.includes(spot.id), `${file.pathname}: ${spot.id}`);
  }
});

test("spot markers: each spot in exactly one marker, near ones merged, the same view gives the same markers", () => {
  const points = [
    { id: "a", x: 100, y: 100 }, { id: "b", x: 120, y: 110 }, { id: "c", x: 300, y: 100 },
    { id: "d", x: 130, y: 90 }, { id: "e", x: 600, y: 400 },
  ];
  const markers = clusterSpots(points, 48);
  const ids = markers.flatMap((marker) => (marker.kind === "spot" ? [marker.id] : marker.ids));
  assert.deepEqual([...ids].sort(), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(markers.map((marker) => (marker.kind === "spot" ? marker.id : marker.ids.join(","))), ["a,b,d", "c", "e"]);
  assert.deepEqual(clusterSpots(points, 48), markers);
  assert.deepEqual(clusterSpots([], 48), []);
  // Far apart, nothing merges.
  assert.ok(clusterSpots(points, 1).every((marker) => marker.kind === "spot"));
});

test("the catalogue download is the bundled file, byte for byte, with its licence and sources", () => {
  const file = readFileSync(new URL("../src/data/surf-spots/cr-pacific.json", import.meta.url), "utf8");
  assert.equal(surfSpotCatalogueText(), file);
  assert.equal(SURF_SPOT_CATALOGUE_URL, "/data/surf-spots/cr-pacific.json");
  const route = readFileSync(new URL("../src/app/data/surf-spots/cr-pacific.json/route.ts", import.meta.url), "utf8");
  assert.match(route, /surfSpotCatalogueText\(\)/);
  assert.match(route, /force-static/);
});
