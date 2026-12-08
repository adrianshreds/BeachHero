import assert from "node:assert/strict";
import { test } from "node:test";
import { BEACH_PLACES } from "../src/lib/beach-geography.ts";
import { LANDING_BEACH_IDS, MAX_NEARBY_ACCURACY_METRES, nearestLandingBeach } from "../src/lib/landing-beach.ts";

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

test("Playa Chamon (id uvita) is pinned on the Colonia/Chamán surf shore, not in Uvita village", () => {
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
