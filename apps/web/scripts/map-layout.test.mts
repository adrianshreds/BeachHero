import assert from "node:assert/strict";
import { test } from "node:test";
import { BEACH_PLACES } from "../src/lib/beach-geography.ts";
import { LANDING_BEACH_IDS, OSA_BEACH_IDS } from "../src/lib/landing-beach.ts";
import { between, fitCamera, toScreen, WORLD_LAT, worldCamera, worldStage } from "../src/lib/maps/camera.ts";
import { clusterPins, inCostaRica, mergeClosest, mergeUntilClean, type Group } from "../src/lib/maps/cluster-pins.ts";
import { isUsable, labelWidth, layoutLabels, pinLabel, placePins, type PinArea } from "../src/lib/maps/place-pins.ts";
import { placePopover, type Box } from "../src/lib/maps/popover-place.ts";
import { zoomBox, ZOOM_KEEP_OUT, ZOOM_SIDE_PADDING } from "../src/lib/maps/preview-inset.ts";
import { ALL_BEACHES_PADDING, markersAt, revealZoom } from "../src/lib/maps/beach-markers.ts";
import { SURF_SPOTS } from "../src/lib/maps/surf-spots.ts";

const positions = LANDING_BEACH_IDS.map((id) => ({ id, ...BEACH_PLACES[id].position }));
const near = (a: number, b: number, within = 0.5) => Math.abs(a - b) <= within;

test("world camera and stage: the provider's whole world once, every longitude and pole to pole, at phone, tablet and desktop sizes", () => {
  // Frames (map body width x map height) with what covers them: a desktop column on the right, a phone card on top.
  for (const [frame, inset] of [
    [{ w: 1112, h: 607 }, { right: 388, bottom: 40 }], [{ w: 1150, h: 627 }, { right: 388, bottom: 40 }], [{ w: 760, h: 520 }, { right: 300, bottom: 40 }],
    [{ w: 353, h: 473 }, { top: 180, bottom: 40 }], [{ w: 353, h: 473 }, { bottom: 40 }], [{ w: 289, h: 420 }, { top: 200, bottom: 40 }],
  ] as const) {
    const where = `${frame.w}x${frame.h} ${JSON.stringify(inset)}`;
    const stage = worldStage(frame, inset);
    const size = { w: stage.width, h: frame.h };
    const top = "top" in inset ? inset.top : 0;
    // The staged map stays inside the room the cards leave.
    assert.ok(stage.left >= 0 && stage.left + stage.width <= frame.w - ("right" in inset ? inset.right : 0) + 0.5, `${where}: stage inside the room`);
    const roomHeight = frame.h - top - inset.bottom;
    assert.ok(stage.width <= Math.max(256, roomHeight) + 0.5, `${where}: no wider than the room is tall (or Google's smallest world)`);
    const camera = worldCamera(size, { top, bottom: inset.bottom });
    // Across: the date line exactly at both edges of the map, so every longitude shows and none repeats.
    const west = toScreen({ lat: 0, lng: -179.999 }, camera, size).x, east = toScreen({ lat: 0, lng: 179.999 }, camera, size).x;
    assert.ok(near(west, 0, 1) && near(east, size.w, 1), `${where}: one world wide (${west}..${east})`);
    // Up and down: the provider's poles (about 85°, the Arctic and Antarctica included) inside the visible room.
    const north = toScreen({ lat: WORLD_LAT, lng: 0 }, camera, size).y, south = toScreen({ lat: -WORLD_LAT, lng: 0 }, camera, size).y;
    // (A room shorter than Google's smallest world, 256 px, keeps the poles on the map, partly under the card.)
    if (roomHeight >= 256) assert.ok(north >= top - 1 && south <= size.h - inset.bottom + 1, `${where}: pole to pole (${north}..${south})`);
    else assert.ok(north >= -1 && south <= size.h + 1 && near((north + south) / 2, top + roomHeight / 2, 1), `${where}: pole to pole on the map (${north}..${south})`);
    const cr = toScreen(BEACH_PLACES.dominical.position, camera, size);
    assert.ok(cr.x > 0 && cr.x < size.w / 2 && cr.y > top && cr.y < size.h - inset.bottom, `${where}: Costa Rica at ${cr.x},${cr.y}`);
  }
  // A camera on a map wider than the world (before the page stages it, or once zoomed in) still fits the
  // world in the height, never crops it.
  const wide = worldCamera({ w: 1112, h: 607 }, { bottom: 40 });
  assert.ok(near(256 * 2 ** wide.zoom, 567, 1));
  // Without fractional zoom the map rounds down, so the whole world still fits.
  assert.equal(worldCamera({ w: 567, h: 607 }, { bottom: 40, fractional: false }).zoom, 1);
  assert.equal(worldCamera({ w: 390, h: 660 }, { fractional: false }).zoom, 0);
});

test("fit camera: points land inside the padded box, centred, also with a big card on the right", () => {
  const size = { w: 1238, h: 650 };
  const padding = { top: 36, bottom: 36, left: 52, right: 436 };
  const camera = fitCamera(positions, size, padding);
  assert.ok(camera);
  const points = positions.map((point) => toScreen(point, camera, size));
  for (const [index, point] of points.entries()) {
    assert.ok(point.x >= padding.left - 0.5 && point.x <= size.w - padding.right + 0.5 && point.y >= padding.top - 0.5 && point.y <= size.h - padding.bottom + 0.5,
      `${positions[index].id} at ${point.x},${point.y} is inside the padded box (the live Pavones bug)`);
  }
  const xs = points.map(({ x }) => x);
  assert.ok(near((Math.min(...xs) + Math.max(...xs)) / 2, (padding.left + size.w - padding.right) / 2, 1));
  // Rounded down without fractional zoom: still inside.
  const rounded = fitCamera(positions, size, padding, { fractional: false });
  assert.ok(rounded && Number.isInteger(rounded.zoom));
  for (const point of positions.map((p) => toScreen(p, rounded, size))) assert.ok(point.x >= 52 && point.x <= size.w - 436);
  // One point: as close as allowed. None: no camera.
  assert.equal(fitCamera([BEACH_PLACES.uvita.position], size, padding, { maxZoom: 11 })?.zoom, 11);
  assert.equal(fitCamera([], size, padding), null);
});

test("camera flight: starts and ends exactly, and crosses the date line the short way", () => {
  const from = { zoom: 2, center: { lat: 10, lng: 170 } };
  const to = { zoom: 10, center: { lat: 9, lng: -170 } };
  assert.deepEqual(between(from, to, 0).zoom, 2);
  assert.ok(near(between(from, to, 1).center.lng, -170, 1e-6) && between(from, to, 1).zoom === 10);
  const middle = between(from, to, 0.5).center.lng;
  assert.ok(middle > 170 || middle < -170, `the flight passes the date line, not Africa (${middle})`);
});

test("clusters: one Costa Rica marker at world zoom, every beach on its own from the coast view", () => {
  const size = { w: 1238, h: 650 };
  const world = worldCamera(size);
  const atWorld = positions.map((p) => ({ id: p.id, ...toScreen(p, world, size) }));
  const merged = clusterPins(atWorld, world.zoom);
  assert.deepEqual(merged.singles, []);
  assert.equal(merged.clusters.length, 1);
  assert.deepEqual([...merged.clusters[0].ids].sort(), [...LANDING_BEACH_IDS].sort());
  assert.ok(positions.every(inCostaRica));
  assert.ok(!inCostaRica({ lat: 12.1, lng: -86.3 }), "Nicaragua is not Costa Rica");

  // The coast camera at the failing live size, a tablet and phones: every featured beach on its own.
  for (const [w, h, right, bottom] of [[1238, 650, 436, 36], [820, 620, 316, 36], [390, 680, 28, 266], [320, 680, 24, 266]]) {
    const coast = fitCamera(positions, { w, h }, { top: 36, left: 52, right, bottom }, { maxZoom: 11 });
    assert.ok(coast && coast.zoom >= 6, `${w}px coast zoom ${coast?.zoom}`);
    const split = clusterPins(positions.map((p) => ({ id: p.id, ...toScreen(p, coast, { w, h }) })), coast.zoom);
    assert.equal(split.singles.length, LANDING_BEACH_IDS.length, `${w}px: every beach after expanding`);
  }
  // Just below the label zoom, close beaches merge and far ones stay apart.
  const pairs = clusterPins([{ id: "a", x: 0, y: 0 }, { id: "b", x: 55, y: 0 }, { id: "c", x: 300, y: 0 }], 5);
  assert.deepEqual(pairs.clusters.map(({ ids }) => ids), [["a", "b"]]);
  assert.deepEqual(pairs.singles, ["c"]);
  assert.deepEqual(clusterPins([{ id: "a", x: 0, y: 0 }, { id: "b", x: 56, y: 0 }], 5).clusters, []);
  // A chain merges into one group (single link).
  assert.equal(clusterPins([{ id: "a", x: 0, y: 0 }, { id: "b", x: 50, y: 0 }, { id: "c", x: 100, y: 0 }], 3).clusters[0].ids.length, 3);
});

test("zoom buttons: no beach dot or label under them, and the coast camera keeps the beaches clear", () => {
  const area = { w: 390, h: 470, bottom: 40, blocked: [zoomBox({ w: 390, h: 470 })] };
  const zoom = area.blocked[0];
  assert.deepEqual(zoom, { left: 390 - ZOOM_KEEP_OUT.w, top: 470 - 40 - ZOOM_KEEP_OUT.h, right: 390, bottom: 470 });
  // A dot under the buttons gets no button; one just outside does.
  assert.equal(isUsable({ x: 370, y: 400 }, area), false);
  assert.equal(isUsable({ x: 300, y: 400 }, area), true);
  // A label that would hang right, into the buttons, goes left or moves up instead.
  const pin = { id: "pavones", name: "Pavones", x: 300, y: 380 };
  const placed = placePins([pin], area)[pin.id];
  const width = labelWidth(pinLabel(pin.name));
  const left = placed.side === "right" ? pin.x + 11 : pin.x - 11 - width;
  const label = { left, right: left + width, top: pin.y + placed.dy - 22, bottom: pin.y + placed.dy + 22 };
  assert.ok(label.right <= zoom.left || label.bottom <= zoom.top, `label ${JSON.stringify(label)} clears the zoom buttons`);
  // The phone coast view, fitted with the zoom room on the right, puts every beach outside the buttons.
  for (const [w, h] of [[353, 472], [296, 420], [814, 380]]) {
    const coast = fitCamera(positions, { w, h }, { top: 36, left: 28, right: ZOOM_SIDE_PADDING, bottom: 76 }, { maxZoom: 12 });
    assert.ok(coast);
    const box = zoomBox({ w, h });
    for (const p of positions) {
      const at = toScreen(p, coast, { w, h });
      assert.ok(isUsable(at, { w, h, bottom: 40, blocked: [box] }), `${w}x${h}: ${p.id} is clear of the zoom buttons`);
    }
  }
});

test("labels: a narrow phone map merges the closest beaches until every label is clean", () => {
  const names: Record<string, string> = { tamarindo: "Tamarindo", "santa-teresa": "Santa Teresa", dominical: "Dominical",
    "playa-hermosa-osa-peninsula-r14207463": "Playa Hermosa - Osa Peninsula", uvita: "Playa Chaman", pavones: "Pavones" };
  // About the drawn width of a 13 px label with its tick, padding and border.
  const width = (name: string) => Math.ceil(name.length * 6.6 + 8) + 37;
  for (const [w, h, top, right] of [[353, 472, 180, 0], [353, 472, 0, 0], [296, 420, 180, 0], [296, 420, 0, 0], [1238, 650, 0, 436], [742, 600, 0, 0]]) {
    const size = { w, h };
    const camera = fitCamera(positions, size, { top: 36 + top, bottom: 76, left: 28, right: Math.max(76, 52 + right) }, { maxZoom: 12 })!;
    const points = Object.fromEntries(positions.map((p) => [p.id, toScreen(p, camera, size)]));
    const area = (groups: Group[]): PinArea => ({ w, h, top, right, bottom: 40, margin: 8, width, center: true,
      blocked: [zoomBox(size), ...groups.map(({ x, y }) => ({ left: x - 48, top: y - 30, right: x + 48, bottom: y + 66 }))] });
    const labelled = (ids: string[]) => ids.map((id) => ({ id, name: names[id], ...points[id] }));
    let grouping = { singles: [...LANDING_BEACH_IDS] as string[], groups: [] as Group[] };
    let labels = layoutLabels(labelled(grouping.singles), area(grouping.groups), "left");
    while (!labels.clean && grouping.singles.length > 0) {
      grouping = mergeClosest(grouping.singles, grouping.groups, points);
      labels = layoutLabels(labelled(grouping.singles), area(grouping.groups), "left");
    }
    const where = `${w}x${h} card ${top}`;
    assert.ok(labels.clean, `${where}: clean labels`);
    assert.deepEqual([...grouping.singles, ...grouping.groups.flatMap(({ ids }) => ids)].sort(), [...LANDING_BEACH_IDS].sort(), `${where}: every beach is a label or in a group`);
    // Where all five used to be named at once, every beach outside Osa still is; the three close Osa pins
    // (Dominical, Playa Hermosa - Osa Peninsula, Playa Chaman) may share one count until the map zooms in.
    if (w >= 742 || top === 0 && w >= 353) assert.ok(grouping.groups.length <= 1 && grouping.groups.every(({ ids }) =>
      ids.every((id) => (OSA_BEACH_IDS as readonly string[]).includes(id))), `${where}: only the Osa pins share a count`);
  }
  // Merging takes the closest pair and never joins two groups.
  const merged = mergeClosest(["a", "b", "c"], [], { a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, c: { x: 100, y: 0 } });
  assert.deepEqual(merged.singles, ["c"]);
  assert.deepEqual(merged.groups.map(({ ids, x, sub }) => [ids, x, sub]), [[["a", "b"], 5, true]]);
  const again = mergeClosest(["c"], merged.groups, { a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, c: { x: 100, y: 0 } });
  assert.deepEqual(again.groups.map(({ ids }) => [...ids].sort()), [["a", "b", "c"]]);
  // Beaches that keep their buttons (a near view's, an open player's) are never merged: the next closest pair is.
  const near = mergeClosest(["a", "b", "c"], [], { a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, c: { x: 40, y: 0 } }, ["a"]);
  assert.deepEqual(near.groups.map(({ ids }) => ids), [["b", "c"]]);
  assert.deepEqual(mergeClosest(["a", "b"], [], { a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }, ["a", "b"]).groups, []);
  // Never clean, both kept: the loop gives up with both still beaches of their own.
  const stuck = mergeUntilClean(["dominical", "uvita"], [], { dominical: { x: 52, y: 232 }, uvita: { x: 235, y: 345 } }, () => ({ clean: false }), ["dominical", "uvita"]);
  assert.deepEqual([stuck.singles, stuck.groups], [["dominical", "uvita"], []]);
});

const MAP: Box = { left: 0, top: 0, right: 1238, bottom: 650 };
const SIZE = { w: 320, h: 290 };
const inside = (rect: { left: number; top: number }, box: Box, size = SIZE) =>
  rect.left >= box.left - 0.5 && rect.top >= box.top - 0.5 && rect.left + size.w <= box.right + 0.5 && rect.top + size.h <= box.bottom + 0.5;
const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const rectOf = (place: { left: number; top: number }, size = SIZE) => ({ left: place.left, top: place.top, right: place.left + size.w, bottom: place.top + size.h });

test("popover: centred above the pin, clear of its label, pointer on the dot", () => {
  const anchor = { x: 600, y: 400 };
  const own = { left: 611, top: 378, right: 731, bottom: 422 };
  const place = placePopover({ anchor, size: SIZE, box: MAP, own });
  assert.equal(place.placement, "above");
  assert.ok(near(place.left + SIZE.w / 2, anchor.x, 2));
  assert.ok(near(place.left + place.pointer, anchor.x, 0.01));
  assert.ok(!overlaps(rectOf(place), own), "the label stays uncovered");
  // The pointer is drawn down to the dot's edge.
  assert.ok(near(place.top + SIZE.h + place.reach, anchor.y - 7, 0.01));
});

test("popover: slides along each edge just enough, and the pointer stays on the pin", () => {
  for (const box of [MAP, { left: 0, top: 0, right: 390, bottom: 680 }]) {
    const size = { w: Math.min(320, (box.right - box.left) * 0.8), h: 260 };
    for (const gap of [0, 8, 24, 60]) {
      for (const anchor of [{ x: box.left + gap, y: 400 }, { x: box.right - gap, y: 400 }]) {
        const place = placePopover({ anchor, size, box });
        assert.ok(inside(place, box, size), `${box.right}px map, ${gap}px from an edge: inside`);
        const tip = place.left + place.pointer;
        assert.ok(Math.abs(tip - anchor.x) <= 12, `pointer tip within 12 px of the pin (${tip} vs ${anchor.x})`);
        // Not moved further than needed: as centred as the box allows.
        const centred = anchor.x - size.w / 2;
        assert.ok(near(place.left, Math.max(box.left, Math.min(box.right - size.w, centred)), 0.5), `${place.left} vs centred ${centred}`);
      }
      // Near the top: below the pin instead.
      const top = placePopover({ anchor: { x: (box.right - box.left) / 2, y: box.top + gap + 10 }, size, box });
      assert.equal(top.placement, "below");
      assert.ok(inside(top, box, size));
    }
  }
});

test("popover: a top edge scrolled out of view flips it, and with no room either way it stays in the box", () => {
  // Only the lower part of the map is on screen.
  const visible = { ...MAP, top: 350 };
  const flipped = placePopover({ anchor: { x: 600, y: 420 }, size: SIZE, box: visible });
  assert.equal(flipped.placement, "below");
  assert.ok(inside(flipped, visible));
  const squeezed = placePopover({ anchor: { x: 600, y: 330 }, size: SIZE, box: { left: 0, top: 100, right: 1238, bottom: 520 } });
  assert.ok(inside(squeezed, { left: 0, top: 100, right: 1238, bottom: 520 }));
  assert.equal(squeezed.placement, "above", "the roomier side");
});

test("popover: never covers the zoom buttons or the question card, and spares a neighbouring beach if it can", () => {
  const box = { left: 0, top: 0, right: 390, bottom: 680 };
  const size = { w: 312, h: 260 };
  const zoom = { left: 0, top: 0, right: 64, bottom: 112 };
  const card = { left: 8, top: 452, right: 382, bottom: 672 };
  for (const anchor of [{ x: 70, y: 300 }, { x: 200, y: 440 }, { x: 350, y: 120 }, { x: 120, y: 160 }]) {
    const place = placePopover({ anchor, size, box, avoid: [zoom, card] });
    const rect = rectOf(place, size);
    assert.ok(inside(place, box, size), JSON.stringify({ anchor, place }));
    assert.ok(!overlaps(rect, zoom) && !overlaps(rect, card), `clear of zoom and card for ${JSON.stringify(anchor)}: ${JSON.stringify(rect)}`);
  }
  // Short of room above its own label (left of the dot), it sits right at the dot, slid clear of the
  // label, rather than over the neighbour below.
  const room = { left: 8, top: 8, right: 1142, bottom: 529 };
  const ownLabel = { left: 59, top: 215, right: 266, bottom: 259 };
  const neighbour = { left: 281, top: 328, right: 449, bottom: 372 };
  const side = { left: 774, top: 16, right: 1134, bottom: 410 };
  const beside = placePopover({ anchor: { x: 277, y: 237 }, size: { w: 320, h: 183 }, box: room, own: ownLabel, avoid: [side, neighbour] });
  assert.equal(beside.fits, true);
  assert.equal(beside.placement, "above");
  const besideRect = rectOf(beside, { w: 320, h: 183 });
  assert.ok(!overlaps(besideRect, ownLabel) && !overlaps(besideRect, neighbour) && !overlaps(besideRect, side), JSON.stringify(besideRect));
  assert.ok(besideRect.left <= 277 && besideRect.right >= 277);
  // It never slides so far that its pointer misses the dot: with no such place it says it does not fit.
  const cornered = placePopover({ anchor: { x: 40, y: 330 }, size, box, avoid: [zoom, card] });
  assert.equal(cornered.fits, false);
  assert.ok(cornered.left <= 40 && cornered.left + size.w >= 40, "the dot stays under the popover's width");
  // Dominical and Uvita a few pixels apart: Dominical's popover leaves Uvita's label free when going below does that.
  const uvita = { left: 200, top: 260, right: 300, bottom: 304 };
  const dominical = placePopover({ anchor: { x: 190, y: 250 }, size, box, avoid: [zoom, uvita], own: { left: 70, top: 228, right: 179, bottom: 272 } });
  assert.ok(!overlaps(rectOf(dominical, size), uvita));
});

test("popover: says when nothing fits, so the page can hide the idle question card", () => {
  const box = { left: 0, top: 0, right: 355, bottom: 430 };
  const card = { left: 12, top: 12, right: 343, bottom: 200 };
  const size = { w: 277, h: 224 };
  const blocked = placePopover({ anchor: { x: 180, y: 250 }, size, box, avoid: [card] });
  assert.equal(blocked.fits, false);
  const free = placePopover({ anchor: { x: 180, y: 250 }, size, box });
  assert.equal(free.fits, true);
  assert.ok(inside(free, box, size));
});

test("labels: a lone beach whose label cannot be placed ends the merging instead of repeating the layout", () => {
  // Review repro: zoom 11 on a 390x470 phone map, Pavones alone in view with its dot under the zoom buttons.
  const size = { w: 390, h: 470 };
  const controls = [zoomBox(size)];
  assert.equal(isUsable({ x: 360, y: 385 }, { ...size, blocked: controls }), false, "a dot under the zoom buttons is not a beach on the map");
  // Even when such a point reaches the layout, the loop stops: one beach has nothing to merge with.
  const points = { pavones: { x: 360, y: 385 } };
  let layouts = 0;
  const result = mergeUntilClean(["pavones"], [], points, (singles, groups) => {
    layouts++;
    assert.ok(layouts < 10, "the layout is not repeated without progress");
    return layoutLabels(singles.map((id) => ({ id, name: "Playa Pavones", ...points[id as "pavones"] })),
      { ...size, margin: 8, center: true, blocked: [...controls, ...groups.map((group) => ({ left: group.x - 48, top: group.y - 30, right: group.x + 48, bottom: group.y + 66 }))] }, "left");
  });
  assert.equal(result.labels.clean, false);
  assert.deepEqual(result.singles, ["pavones"]);
  assert.equal(layouts, 1);
  // A group and a beach whose label never fits: one merge, then no pair is left, and it stops.
  const twice = mergeUntilClean(["a", "b", "c"], [], { a: { x: 10, y: 10 }, b: { x: 20, y: 10 }, c: { x: 300, y: 300 } }, () => ({ clean: false }));
  assert.deepEqual(twice.singles, []);
  assert.equal(twice.groups.length, 1);
});

// No two /map markers' 44 px targets overlap (QA of HERO-35: a count that grew towards Bejuco covered it).
const apart = (markers: { x: number; y: number }[], where: string) => {
  for (const [index, a] of markers.entries()) {
    for (const b of markers.slice(index + 1)) {
      assert.ok(Math.abs(a.x - b.x) >= 44 || Math.abs(a.y - b.y) >= 44, `${where}: markers at ${a.x},${a.y} and ${b.x},${b.y} overlap`);
    }
  }
};

test("/map fits all 59 beaches at phone and desktop sizes, counts every one once, and can show each on its own", () => {
  const featured = Object.fromEntries(Object.entries(BEACH_PLACES).map(([id, { position }]) => [id, position]));
  const spots = Object.fromEntries(SURF_SPOTS.filter(({ id }) => !featured[id]).map(({ id, position }) => [id, position]));
  const all = [...Object.values(featured), ...Object.values(spots)];
  assert.equal(all.length, 59);
  const options = { nearFeatured: "merge" as const, spotZoom: 0, name: (id: string) => id, labels: (singles: { id: string }[]) => [singles.map(({ id }) => id)] };
  // The /map frame at 320, 390, 1280 and 1440 px wide windows (and a short phone).
  for (const size of [{ w: 288, h: 380 }, { w: 358, h: 380 }, { w: 358, h: 470 }, { w: 690, h: 374 }, { w: 790, h: 468 }]) {
    for (const fractional of [true, false]) {
      const where = `${size.w}x${size.h}${fractional ? "" : " whole zoom"}`;
      const camera = fitCamera(all, size, ALL_BEACHES_PADDING(), { minZoom: 6, fractional })!;
      // Google never has to clamp the fit to /map's minimum zoom, which would push beaches out of view.
      const fit = fitCamera(all, size, ALL_BEACHES_PADDING(), { fractional })!;
      assert.ok(fit.zoom >= 6, `${where}: fit zoom ${fit.zoom}`);
      const { clusters, singles } = markersAt(camera, size, featured, spots, options);
      const ids = [...clusters.flatMap((cluster) => cluster.ids), ...singles.map(({ id }) => id)];
      assert.equal(ids.length, 59, `${where}: ${ids.length} beaches in markers`);
      assert.equal(new Set(ids).size, 59, `${where}: each beach in one marker`);
      for (const { x, y } of [...clusters, ...singles]) assert.ok(x >= 28 && y >= 28 && x <= size.w - 28 && y <= size.h - 68, `${where}: marker at ${x},${y}`);
      apart([...clusters, ...singles], where);
      // Zooming in on the middle of the coast, step by step, never draws overlapping markers either.
      for (let zoom = Math.ceil(camera.zoom * 4) / 4; zoom <= 13; zoom += 0.25) {
        const view = markersAt({ center: camera.center, zoom }, size, featured, spots, options);
        apart([...view.clusters, ...view.singles], `${where} at zoom ${zoom}`);
      }
    }
    // Every beach, centred, becomes a marker of its own by the closest zoom.
    for (const id of [...Object.keys(featured), ...Object.keys(spots)]) {
      const zoom = revealZoom(id, size, 6, featured, spots, options);
      const shown = markersAt({ center: featured[id] ?? spots[id], zoom }, size, featured, spots, options);
      assert.ok(shown.singles.some((single) => single.id === id), `${size.w}x${size.h}: ${id} alone at zoom ${zoom}`);
      apart([...shown.clusters, ...shown.singles], `${size.w}x${size.h}: ${id} shown`);
      assert.ok(zoom >= 9 && zoom <= 13, `${id}: zoom ${zoom}`);
    }
  }
});
