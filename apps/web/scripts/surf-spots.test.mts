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

test("the surf spot catalogue: every point traceable to an OSM beach and an atlas surf mark, on the Pacific side", () => {
  assert.equal(catalogue.count, catalogue.spots.length);
  assert.equal(SURF_SPOTS.length, catalogue.spots.length);
  const osm = catalogue.sources.find((source: { id: string }) => source.id === "osm");
  assert.equal(osm.licence, "ODbL 1.0");
  assert.equal(osm.text, "© OpenStreetMap contributors");
  assert.match(osm.extract_sha256, /^[0-9a-f]{64}$/);
  const ids = new Set<string>();
  for (const spot of catalogue.spots) {
    assert.ok(!ids.has(spot.id), `${spot.id}: id used once`);
    ids.add(spot.id);
    assert.match(spot.id, /^[a-z0-9-]+-[nwr]\d+$/, `${spot.id}: id ends with its OSM element`);
    assert.equal(spot.id.slice(spot.id.lastIndexOf("-") + 1), `${spot.osm.type[0]}${spot.osm.id}`);
    assert.ok(["node", "way", "relation"].includes(spot.osm.type) && Number.isInteger(spot.osm.version), `${spot.id}: OSM element and version`);
    assert.ok(spot.ict.length > 0 && spot.ict.every((ref: { map: string; page: number }) => /^\d+P$/.test(ref.map) && ref.page > 0), `${spot.id}: atlas surf mark`);
    // Costa Rica's Pacific provinces (Limón is the Caribbean side), inside the country's Pacific box.
    assert.ok(["Guanacaste", "Puntarenas"].includes(spot.province), `${spot.id}: Pacific province`);
    assert.ok(spot.area.length > 1, `${spot.id}: canton`);
    assert.ok(spot.lat > 8 && spot.lat < 11.3 && spot.lng > -86 && spot.lng < -82.9, `${spot.id}: in the Costa Rica Pacific box`);
  }
});

test("no clip beach is repeated as a spot: each is linked once, and no spot with its name is near its pin", () => {
  const linked = catalogue.linked_beaches.map(({ beach }: { beach: string }) => beach);
  assert.deepEqual([...linked].sort(), [...LANDING_BEACH_IDS].sort());
  const uvita = catalogue.linked_beaches.find(({ beach }: { beach: string }) => beach === "uvita");
  assert.ok(uvita.aliases.includes("Playa Uvita") && uvita.aliases.includes("Playa Chamán"), "Playa Chamon keeps its older and park names as aliases");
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
