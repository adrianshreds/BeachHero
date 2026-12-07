import assert from "node:assert/strict";
import test from "node:test";
import { BEACH_PLACES } from "../src/lib/beach-geography.ts";
import { fitPadding } from "../src/lib/maps/surf-style.ts";
import { PIN_HEIGHT, labelWidth, placePins, type PinPlacement } from "../src/lib/maps/place-pins.ts";

const IDS = ["tamarindo", "santa-teresa", "dominical", "uvita", "pavones"] as const;
const NAMES: Record<string, string> = {
  tamarindo: "Tamarindo", "santa-teresa": "Santa Teresa", dominical: "Playa Dominical", uvita: "Playa Uvita", pavones: "Pavones",
};

// The points a map fitted to the five beaches would report (a linear stand-in for the projection).
function fitted(w: number, h: number) {
  const PADDING = fitPadding(w);
  const lat = IDS.map((id) => BEACH_PLACES[id].position.lat);
  const lng = IDS.map((id) => BEACH_PLACES[id].position.lng);
  const [north, south, east, west] = [Math.max(...lat), Math.min(...lat), Math.max(...lng), Math.min(...lng)];
  const k = Math.min((w - PADDING.left - PADDING.right) / (east - west), (h - PADDING.top - PADDING.bottom) / (north - south));
  const offsetX = PADDING.left + ((w - PADDING.left - PADDING.right) - (east - west) * k) / 2;
  const offsetY = PADDING.top + ((h - PADDING.top - PADDING.bottom) - (north - south) * k) / 2;
  return IDS.map((id) => ({ id, name: NAMES[id],
    x: offsetX + (BEACH_PLACES[id].position.lng - west) * k, y: offsetY + (north - BEACH_PLACES[id].position.lat) * k }));
}

function boxes(pins: ReturnType<typeof fitted>, placed: Record<string, PinPlacement>) {
  return pins.map((pin) => {
    const { side, dy } = placed[pin.id];
    const width = labelWidth(pin.name);
    const left = side === "right" ? pin.x + 11 : pin.x - 11 - width;
    const top = pin.y + dy - PIN_HEIGHT / 2;
    return { pin, left, top, right: left + width, bottom: top + PIN_HEIGHT };
  });
}

for (const [w, h] of [[284, 400], [320, 400], [352, 400], [390, 437], [600, 500], [1152, 620]]) {
  test(`beach labels never overlap each other, a beach point or the edge on a ${w}x${h} map`, () => {
    const pins = fitted(w, h);
    const placed = placePins(pins, { w, h });
    assert.deepEqual(Object.keys(placed).sort(), [...IDS].sort());
    const all = boxes(pins, placed);
    for (const a of all) {
      assert.ok(a.left >= 0 && a.right <= w && a.top >= 0 && a.bottom <= h, `${a.pin.id} stays inside the map`);
      for (const other of pins) {
        if (other.id === a.pin.id) continue;
        const covers = a.left < other.x + 7 && a.right > other.x - 7 && a.top < other.y + 7 && a.bottom > other.y - 7;
        assert.ok(!covers, `${a.pin.id}'s label does not cover ${other.id}'s point`);
      }
      for (const b of all) {
        if (a === b) continue;
        const apart = a.right + 8 <= b.left || b.right + 8 <= a.left || a.bottom + 8 <= b.top || b.bottom + 8 <= a.top;
        assert.ok(apart, `${a.pin.id} and ${b.pin.id} have distinct touch areas`);
      }
    }
  });
}

test("a lone beach keeps its label beside its point", () => {
  assert.deepEqual(placePins([{ id: "a", name: "Pavones", x: 100, y: 100 }], { w: 400, h: 300 }), { a: { side: "right", dy: 0 } });
});
