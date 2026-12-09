import assert from "node:assert/strict";
import { test } from "node:test";
import { BEACH_PLACES } from "../src/lib/beach-geography.ts";
import { LANDING_BEACH_IDS, MAX_NEARBY_ACCURACY_METRES, OSA_BEACH_IDS, locationView, nearbyLandingBeaches, nearestLandingBeach } from "../src/lib/landing-beach.ts";

const beaches = LANDING_BEACH_IDS.map((id) => ({ id, position: BEACH_PLACES[id].position }));
const find = (latitude: number, longitude: number, accuracy = 10, places = beaches) =>
  nearestLandingBeach({ latitude, longitude, accuracy }, places);

test("landing location uses the five supported pins, including Uvita", () => {
  assert.deepEqual([...LANDING_BEACH_IDS].sort(), Object.keys(BEACH_PLACES).sort());
  for (const { id, position } of beaches) {
    assert.deepEqual(find(position.lat, position.lng, 24_000), { kind: "match", beachId: id });
  }
  assert.deepEqual(find(8.98, -79.52), { kind: "none" });
  assert.deepEqual(find(25.76, -80.19), { kind: "none" });
  assert.deepEqual(find(48.86, 2.35), { kind: "none" });
});

test("landing proximity has a 50 km cutoff, wraps longitude, and breaks ties by ID", () => {
  const roundTrip = (km: number) => km * 180 / (Math.PI * 6371);
  const base = [{ id: "uvita", position: { lat: 0, lng: 0 } }] satisfies typeof beaches;
  assert.deepEqual(find(roundTrip(49), 0, 10, base), { kind: "match", beachId: "uvita" });
  assert.deepEqual(find(roundTrip(51), 0, 10, base), { kind: "none" });
  assert.deepEqual(find(0, -179.9, 10, [{ id: "uvita", position: { lat: 0, lng: 179.9 } }]), { kind: "match", beachId: "uvita" });
  assert.deepEqual(find(90, -179, 10, [{ id: "uvita", position: { lat: 89.95, lng: 179 } }]), { kind: "match", beachId: "uvita" });
  assert.deepEqual(find(0, 0, 10, [{ id: "uvita", position: { lat: 0, lng: 0.1 } },
    { id: "dominical", position: { lat: 0, lng: -0.1 } }]), { kind: "match", beachId: "dominical" });
});

test("landing proximity rejects invalid or overly approximate readings", () => {
  const { lat, lng } = BEACH_PLACES.dominical.position;
  assert.deepEqual(find(lat, lng, MAX_NEARBY_ACCURACY_METRES), { kind: "match", beachId: "dominical" });
  for (const result of [find(lat, lng, 26_000), find(lat, lng, -1), find(lat, lng, NaN),
    find(Infinity, lng), find(lat, NaN), find(91, lng), find(lat, -181)]) {
    assert.deepEqual(result, { kind: "imprecise" });
  }
});

// Points a given number of metres north of a position, along the meridian, using the same Earth
// radius as the app (12,742,000 m diameter).
const north = (lat: number, metres: number) => lat + (metres / 6_371_000) * (180 / Math.PI);
const nearby = (latitude: number, longitude: number, accuracy = 10, places = beaches) =>
  nearbyLandingBeaches({ latitude, longitude, accuracy }, places);

test("home map: every listed beach within 50 km, nearest first, only public IDs", () => {
  for (const { id, position } of beaches) {
    const result = nearby(position.lat, position.lng);
    assert.equal(result.kind, "match");
    assert.equal(result.kind === "match" && result.beachIds[0], id);
  }
  const { lat, lng } = BEACH_PLACES.dominical.position;
  const osa = ["dominical", "playa-hermosa-osa-peninsula-r14207463", "uvita"];
  assert.deepEqual(nearby(lat, lng), { kind: "match", beachIds: osa });
  assert.deepEqual(nearby(9.2512, -83.8643, 25), { kind: "match", beachIds: osa });
  assert.deepEqual(nearby(10.3, -85.84), { kind: "match", beachIds: ["tamarindo"] });
  // The result holds the IDs and nothing else: not the reading, not a distance.
  const serialized = JSON.stringify(nearby(9.251234567, -83.864321987, 25));
  assert.ok(!serialized.includes("9.25") && !serialized.includes("83.86") && !serialized.includes("distance"));
});

test("home map: 50 km is inclusive, 50,001 m is out, and the old nearest-beach answer is unchanged", () => {
  const one = [{ id: "uvita", position: { lat: 0, lng: 0 } }] satisfies typeof beaches;
  assert.deepEqual(nearby(north(0, 49_999.999), 0, 10, one), { kind: "match", beachIds: ["uvita"] });
  assert.deepEqual(nearby(north(0, 50_000), 0, 10, one), { kind: "match", beachIds: ["uvita"] });
  assert.deepEqual(nearby(north(0, 50_001), 0, 10, one), { kind: "none" });
  assert.deepEqual(nearby(north(0, -50_001), 0, 10, one), { kind: "none" });
  assert.deepEqual(find(BEACH_PLACES.dominical.position.lat, BEACH_PLACES.dominical.position.lng), { kind: "match", beachId: "dominical" });
});

test("home map: the date line wraps and the poles give numbers, not NaN", () => {
  const east = [{ id: "uvita", position: { lat: 0, lng: 179.9 } }] satisfies typeof beaches;
  const west = [{ id: "uvita", position: { lat: 0, lng: -179.9 } }] satisfies typeof beaches;
  assert.deepEqual(nearby(0, -179.9, 10, east), { kind: "match", beachIds: ["uvita"] });
  assert.deepEqual(nearby(0, 179.9, 10, west), { kind: "match", beachIds: ["uvita"] });
  for (const pole of [90, -90]) {
    const near = [{ id: "uvita", position: { lat: pole > 0 ? 89.95 : -89.95, lng: 123 } }] satisfies typeof beaches;
    const equator = [{ id: "uvita", position: { lat: 0, lng: 0 } }] satisfies typeof beaches;
    // 0.05 degrees of latitude is about 5.6 km, whatever the longitude at the pole.
    assert.deepEqual(nearby(pole, -45, 10, near), { kind: "match", beachIds: ["uvita"] });
    assert.deepEqual(nearby(pole, 0, 10, equator), { kind: "none" });
    assert.deepEqual(nearby(pole, 0, 10, beaches), { kind: "none" });
  }
});

test("home map: empty, single and duplicate candidates", () => {
  assert.deepEqual(nearby(0, 0, 10, []), { kind: "none" });
  assert.deepEqual(nearby(0, 0, 10, [{ id: "uvita", position: { lat: 0, lng: 0 } }]), { kind: "match", beachIds: ["uvita"] });
  assert.deepEqual(nearby(0, 0, 10, [{ id: "uvita", position: { lat: 0, lng: 0 } }, { id: "uvita", position: { lat: 0, lng: 0.01 } }]),
    { kind: "match", beachIds: ["uvita"] });
  // Equal distances are ordered by ID.
  assert.deepEqual(nearby(0, 0, 10, [{ id: "uvita", position: { lat: 0, lng: 0.1 } }, { id: "dominical", position: { lat: 0, lng: -0.1 } }]),
    { kind: "match", beachIds: ["dominical", "uvita"] });
});

test("home map: unreliable readings are imprecise, never 'far away'", () => {
  const { lat, lng } = BEACH_PLACES.dominical.position;
  assert.equal(nearby(lat, lng, 25_000).kind, "match");
  for (const [latitude, longitude, accuracy] of [[lat, lng, 25_001], [lat, lng, -1], [lat, lng, NaN], [lat, lng, Infinity],
    [90.0001, lng, 10], [-90.0001, lng, 10], [lat, 180.0001, 10], [lat, -180.0001, 10], [NaN, lng, 10], [lat, NaN, 10]]) {
    assert.deepEqual(nearby(latitude, longitude, accuracy), { kind: "imprecise" }, `${latitude},${longitude} ±${accuracy}`);
  }
});

test("home map: far places find nothing (distances checked)", () => {
  const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
    const r = Math.PI / 180;
    const h = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2;
    return 12_742 * Math.asin(Math.sqrt(h));
  };
  for (const [name, place] of Object.entries({
    Madrid: { lat: 40.4168, lng: -3.7038 }, "San José": { lat: 9.9281, lng: -84.0907 },
    "Puerto Viejo": { lat: 9.65, lng: -82.75 }, Fiji: { lat: -17.7, lng: 179.9 }, "South Pole": { lat: -90, lng: 0 },
  })) {
    const closest = Math.min(...beaches.map(({ position }) => km(place, position)));
    assert.ok(closest > 50, `${name} is ${closest.toFixed(1)} km from the nearest beach`);
    assert.deepEqual(nearby(place.lat, place.lng), { kind: "none" }, name);
  }
});

test("home map: which view a location result opens", () => {
  assert.equal(locationView("match"), "area");
  assert.equal(locationView("none"), "osa");
  for (const outcome of ["imprecise", "denied", "unavailable", "timeout"] as const) assert.equal(locationView(outcome), "world");
  assert.deepEqual([...OSA_BEACH_IDS], ["dominical", "playa-hermosa-osa-peninsula-r14207463", "uvita"]);
});

test("Playa Chaman (id uvita) is pinned on the Colonia/Chamán surf shore, not in Uvita village", () => {
  const metres = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
    const rad = Math.PI / 180;
    const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
    return Math.hypot(x, (b.lat - a.lat) * rad) * 6_371_000;
  };
  const pin = BEACH_PLACES.uvita.position;
  const village = { lat: 9.1731, lng: -83.7364 }; // OSM node 377777907, the old pin
  const coloniaEntrance = { lat: 9.15102, lng: -83.73727 }; // OSM node 10542035746, SINAC sector Colonia
  const puntaUvitaTip = { lat: 9.14749, lng: -83.76171 }; // end of the tombolo, OSM coastline way 1009167811
  assert.ok(pin.lat < village.lat && metres(pin, village) > 2_000, "moved south off the village");
  assert.ok(metres(pin, coloniaEntrance) < 400, "on the shore beside the Colonia sector");
  assert.ok(metres(pin, puntaUvitaTip) > 2_000, "not on the tombolo tip");
  assert.equal(BEACH_PLACES.uvita.outline, undefined, "no mapped outline, so still manual-only");
});
