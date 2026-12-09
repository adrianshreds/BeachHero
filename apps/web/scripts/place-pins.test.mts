import assert from "node:assert/strict";
import test from "node:test";
import { BEACH_PLACES } from "../src/lib/beach-geography.ts";
import { centerFor, fitPadding } from "../src/lib/maps/surf-style.ts";
import { LABEL_MAX_WIDTH, PIN_HEIGHT, isUsable, labelWidth, layoutLabels, markerDotBox, pinLabel, placePins, type PinPlacement } from "../src/lib/maps/place-pins.ts";

const IDS = ["tamarindo", "santa-teresa", "dominical", "uvita", "pavones"] as const;
const NAMES: Record<string, string> = {
  tamarindo: "Tamarindo", "santa-teresa": "Santa Teresa", dominical: "Dominical", uvita: "Playa Chaman", pavones: "Pavones",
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
    const width = labelWidth(pinLabel(pin.name));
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

test("fit padding leaves room for what covers the map, and the zoom buttons move with their side", () => {
  assert.deepEqual(fitPadding(1152), { top: 36, right: 52, bottom: 36, left: 28 });
  assert.deepEqual(fitPadding(1152, { right: 400, bottom: 0 }, "left"), { top: 36, right: 28 + 400, bottom: 36, left: 52 });
  assert.deepEqual(fitPadding(390, { right: 0, bottom: 416 }, "left"), { top: 36, right: 28, bottom: 36 + 416, left: 52 });
});

test("a chosen beach is centred in the part of the map nothing covers", () => {
  const dominical = BEACH_PLACES.dominical.position;
  assert.deepEqual(centerFor(dominical, 10, { right: 0, bottom: 0 }), dominical);
  // Covered on the right: the center moves east, so the beach sits left of the middle by half the cover.
  const east = centerFor(dominical, 10, { right: 400, bottom: 0 });
  assert.ok(Math.abs(east.lat - dominical.lat) < 1e-9);
  const pixels = (east.lng - dominical.lng) / 360 * 256 * 2 ** 10;
  assert.ok(Math.abs(pixels - 200) < 0.001, `half of 400px, got ${pixels}`);
  // Covered along the bottom: the center moves south.
  const south = centerFor(dominical, 10, { right: 0, bottom: 300 });
  assert.ok(south.lat < dominical.lat && Math.abs(south.lng - dominical.lng) < 1e-9);
  const world = 256 * 2 ** 10;
  const y = (lat: number) => { const s = Math.sin(lat * Math.PI / 180); return world * (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)); };
  assert.ok(Math.abs(y(south.lat) - y(dominical.lat) - 150) < 0.01);
});

test("beaches under the cover or out of sight are not placed and take no room", () => {
  const size = { w: 1000, h: 600, right: 400, bottom: 0 };
  assert.equal(isUsable({ x: 500, y: 300 }, size), true);
  assert.equal(isUsable({ x: 700, y: 300 }, size), false);
  assert.equal(isUsable({ x: -5, y: 300 }, size), false);
  const placed = placePins([{ id: "a", name: "Pavones", x: 560, y: 100 }], size);
  // Beside its point it would reach under the cover, so the label hangs on the other side.
  assert.equal(placed.a.side, "left");
});

test("a pin shows the short form of a bracketed name and is measured by it", () => {
  assert.equal(pinLabel("Playa Chaman (Punta Uvita)"), "Playa Chaman");
  assert.equal(pinLabel("Playa Hermosa - Osa Peninsula"), "Playa Hermosa - Osa Peninsula");
  assert.equal(pinLabel("Dominical"), "Dominical");
  assert.equal(pinLabel("(only brackets)"), "(only brackets)");
  const area = { w: 284, h: 400 };
  const full = placePins([{ id: "uvita", name: "Playa Chaman (Punta Uvita)", x: 270, y: 200 }], area);
  const short = placePins([{ id: "uvita", name: "Playa Chaman", x: 270, y: 200 }], area);
  assert.deepEqual(full, short);
});

test("QA of 539eed9: a label never covers a neighbouring marker's dot, and a long name is measured at the label's width", () => {
  // Playa Hermosa South chosen on a 320 px phone, with the Playa Hermosa dot just above it.
  const area = { w: 292, h: 330, margin: 8, center: true };
  const chosen = { id: "south", name: "Playa Hermosa South", x: 146, y: 165 };
  const neighbour = { x: 150, y: 118 };
  const { placed, clean } = layoutLabels([chosen], { ...area, blocked: [markerDotBox(neighbour)] }, "left");
  assert.ok(clean);
  const { side, dy } = placed.south;
  const width = labelWidth(chosen.name);
  const left = side === "right" ? chosen.x + 11 : side === "left" ? chosen.x - 11 - width : chosen.x - width / 2;
  const top = chosen.y + dy - PIN_HEIGHT / 2;
  const dot = markerDotBox(neighbour);
  assert.ok(left >= dot.right || left + width <= dot.left || top >= dot.bottom || top + PIN_HEIGHT <= dot.top,
    `label ${JSON.stringify({ side, dy })} clears the neighbouring dot`);
  // Without the neighbour it would sit straight over that dot (the defect).
  const alone = layoutLabels([chosen], area, "left").placed.south;
  assert.notDeepEqual(alone, placed.south);
  // A name longer than the label wraps inside it; the layout reserves the same width the CSS allows.
  assert.equal(labelWidth("Playa Hermosa - Osa Peninsula"), LABEL_MAX_WIDTH);
  assert.equal(LABEL_MAX_WIDTH, 190);
});

// Label boxes on the check-in map, checked to stay on the map and clear of each other and of other dots.
function wholeAndApart(pins: { id: string; name: string; x: number; y: number }[], area: { w: number; h: number }, placed: Record<string, PinPlacement>) {
  const boxes = pins.map((pin) => {
    const { side, dy } = placed[pin.id];
    const width = labelWidth(pinLabel(pin.name));
    const left = side === "right" ? pin.x + 11 : side === "left" ? pin.x - 11 - width : pin.x - width / 2;
    return { id: pin.id, left, right: left + width, top: pin.y + dy - PIN_HEIGHT / 2, bottom: pin.y + dy + PIN_HEIGHT / 2 };
  });
  for (const box of boxes) {
    assert.ok(box.left >= 4 && box.right <= area.w - 4 && box.top >= 4 && box.bottom <= area.h - 4, `${box.id} stays on the map`);
    for (const other of boxes) {
      if (other !== box) assert.ok(box.right <= other.left || other.right <= box.left || box.bottom <= other.top || other.bottom <= box.top, `${box.id} clear of ${other.id}`);
    }
    for (const pin of pins) {
      if (pin.id !== box.id) assert.ok(box.right <= pin.x - 7 || pin.x + 7 <= box.left || box.bottom <= pin.y - 7 || pin.y + 7 <= box.top, `${box.id} does not cover ${pin.id}'s point`);
    }
  }
  return boxes;
}

test("dots that all but coincide do not block each other's labels: Dominical, Playa Hermosa and Playa Chaman on a 390 px /map", () => {
  // The points the check-in map reports at 390 × 844 once it fits the six beaches (QA of 0983896).
  const pins = [
    { id: "tamarindo", name: "Tamarindo", x: 28, y: 136.9 }, { id: "santa-teresa", name: "Santa Teresa", x: 96.4, y: 204.9 },
    { id: "dominical", name: "Dominical", x: 230, y: 245.6 }, { id: "hermosa", name: "Playa Hermosa", x: 239.5, y: 252.7 },
    { id: "uvita", name: "Playa Chaman", x: 242.5, y: 255.8 }, { id: "pavones", name: "Pavones", x: 304, y: 333.8 },
  ];
  const area = { w: 358, h: 472.625 };
  const { placed, clean } = layoutLabels(pins, area);
  assert.equal(clean, true);
  // The layout reviewed at 98f3608: the three Osa labels stack on the left, north to south, like the list.
  assert.deepEqual(placed, { tamarindo: { side: "right", dy: -52 }, "santa-teresa": { side: "right", dy: -52 }, dominical: { side: "left", dy: 0 },
    hermosa: { side: "left", dy: 52 }, uvita: { side: "left", dy: 104 }, pavones: { side: "left", dy: 104 } });
  wholeAndApart(pins, area, placed);
});

test("on a 320 px /map with no clean layout every label still stays whole, apart and off other dots", () => {
  // The same six beaches as fitted on a 320 × 640 phone (review of 98f3608: Pavones was pushed off the map).
  const pins = [
    { id: "tamarindo", name: "Tamarindo", x: 23.7, y: 103.8 }, { id: "santa-teresa", name: "Santa Teresa", x: 82.8, y: 162.6 },
    { id: "dominical", name: "Dominical", x: 198.1, y: 197.7 }, { id: "hermosa", name: "Playa Hermosa", x: 206.3, y: 203.8 },
    { id: "uvita", name: "Playa Chaman", x: 208.9, y: 206.5 }, { id: "pavones", name: "Pavones", x: 262, y: 273.8 },
  ];
  const area = { w: 288, h: 380 };
  const { placed, clean } = layoutLabels(pins, area);
  assert.equal(clean, false);
  wholeAndApart(pins, area, placed);
});
