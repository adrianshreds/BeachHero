import assert from "node:assert/strict";
import { test } from "node:test";
import { BOUNDARY_METRES, detectBeach, MAX_ACCURACY_METRES, metresFromOutline } from "../src/lib/beach-detect.ts";
import { BEACH_PLACES, type BeachPlace, type Point } from "../src/lib/beach-geography.ts";

// A synthetic square about 220 m across.
const square: Point[] = [[9, -84], [9, -83.998], [9.002, -83.998], [9.002, -84]];
const places: Record<string, BeachPlace> = { one: { position: { lat: 9.001, lng: -83.999 }, source: "synthetic", outline: square } };
const metresNorth = (metres: number) => 9.002 + metres / 110_570;
const at = (latitude: number, accuracy: number, longitude = -83.999) => detectBeach({ latitude, longitude, accuracy }, places);

test("distance is zero inside an outline and measured from its edge outside", () => {
  assert.equal(metresFromOutline(9.001, -83.999, square), 0);
  assert.ok(Math.abs(metresFromOutline(metresNorth(300), -83.999, square) - 300) < 1);
});

test("a beach is suggested only when the whole accuracy circle is inside its boundary", () => {
  assert.deepEqual(at(9.001, 20), { kind: "match", beachId: "one" });
  assert.deepEqual(at(metresNorth(BOUNDARY_METRES - 40), 30), { kind: "match", beachId: "one" });
  assert.deepEqual(at(metresNorth(BOUNDARY_METRES - 10), 30), { kind: "imprecise" });
  assert.deepEqual(at(metresNorth(BOUNDARY_METRES + 50), 20), { kind: "none" });
  assert.deepEqual(at(9.001, MAX_ACCURACY_METRES + 1), { kind: "imprecise" });
  for (const accuracy of [Number.NaN, -1, Number.POSITIVE_INFINITY]) assert.deepEqual(at(9.001, accuracy), { kind: "imprecise" });
  assert.deepEqual(at(Number.NaN, 10), { kind: "imprecise" });
});

test("overlapping boundaries are left to the person", () => {
  const two = { ...places, two: { ...places.one, outline: square.map(([lat, lng]) => [lat + 0.0021, lng] as const) } };
  assert.deepEqual(detectBeach({ latitude: 9.00205, longitude: -83.999, accuracy: 10 }, two), { kind: "overlap" });
});

test("pilot geography: each outlined beach is detectable, apart from the others, and Playa Chaman (id uvita) is manual", () => {
  const outlined = Object.entries(BEACH_PLACES).filter(([, place]) => place.outline);
  assert.deepEqual(outlined.map(([id]) => id).sort(), ["dominical", "pavones", "santa-teresa", "tamarindo"]);
  for (const [id, { position, outline }] of outlined) {
    assert.ok(metresFromOutline(position.lat, position.lng, outline!) <= BOUNDARY_METRES, `${id} pin is on its beach`);
    const [latitude, longitude] = outline![0];
    assert.deepEqual(detectBeach({ latitude, longitude, accuracy: 15 }, BEACH_PLACES), { kind: "match", beachId: id });
    for (const [other, place] of outlined) {
      if (other === id) continue;
      for (const [lat, lng] of outline!) {
        assert.ok(metresFromOutline(lat, lng, place.outline!) > 2 * (BOUNDARY_METRES + MAX_ACCURACY_METRES), `${id} and ${other}`);
      }
    }
  }
  const { lat, lng } = BEACH_PLACES.uvita.position;
  assert.deepEqual(detectBeach({ latitude: lat, longitude: lng, accuracy: 5 }, BEACH_PLACES), { kind: "none" });
});
