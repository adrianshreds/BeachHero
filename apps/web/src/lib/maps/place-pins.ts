// Chooses which side of its dot each beach label hangs on, and whether it moves up or down,
// so that no two labels or dots overlap and every label stays inside the map. Pure: it works
// from the pixel points the map reports, so it adapts to a phone, a desktop and a zoomed map.
// "center": the label sits straight above or below its dot (only with a vertical shift), joined by a stem.
export type PinPlacement = { side: "left" | "right" | "center"; dy: number };
export type PinInput = { id: string; name: string; x: number; y: number };

export const PIN_HEIGHT = 44;
const GAP = 8;
const MARGIN = 4;
// From the dot's center to the label's near edge (the dot is 14px wide).
const OFFSET = 11;
const DOT = 9;
const STEP = PIN_HEIGHT + GAP;
const SHIFTS = [0, -STEP, STEP, -2 * STEP, 2 * STEP, -3 * STEP, 3 * STEP, -4 * STEP, 4 * STEP];

export type Box = { left: number; top: number; right: number; bottom: number };

// A label is at most this wide; a longer name wraps onto a second line inside the same 44 px tall label
// (`.pin` in surf-map.module.css uses the same limit), so the text never runs past the label's edge.
export const LABEL_MAX_WIDTH = 190;

// A generous width for a 13px semibold label with padding and room for the selection tick.
export function labelWidth(name: string) {
  return Math.min(LABEL_MAX_WIDTH, Math.round(name.length * 7 + 40));
}

// The visible part of an unlabelled round marker (an 18 px spot dot or a 26 px beach dot, rings included),
// for `PinArea.blocked`: no label may cover it, so a tap on that marker reaches that marker.
export const MARKER_DOT = 13;
export const markerDotBox = (point: { x: number; y: number }): Box =>
  ({ left: point.x - MARKER_DOT, right: point.x + MARKER_DOT, top: point.y - MARKER_DOT, bottom: point.y + MARKER_DOT });

// The text a pin shows. A name with a bracketed part, such as "Playa Chaman (Punta Uvita)", is shown
// on the map without it so it fits a phone; the list, headings and the pin's accessible name keep the full name.
export function pinLabel(name: string) {
  return name.replace(/\s*\([^)]*\)$/, "") || name;
}

const overlaps = (a: Box, b: Box, gap = 0) =>
  a.left < b.right + gap && b.left < a.right + gap && a.top < b.bottom + gap && b.top < a.bottom + gap;

function labelBox(pin: PinInput, side: PinPlacement["side"], dy: number, measure = labelWidth): Box {
  const width = measure(pinLabel(pin.name));
  const left = side === "right" ? pin.x + OFFSET : side === "left" ? pin.x - OFFSET - width : pin.x - width / 2;
  const top = pin.y + dy - PIN_HEIGHT / 2;
  return { left, top, right: left + width, bottom: top + PIN_HEIGHT };
}

const stemBox = (pin: PinInput, dy: number): Box | null =>
  dy === 0 ? null : { left: pin.x - 1, right: pin.x + 1, top: Math.min(pin.y, pin.y + dy), bottom: Math.max(pin.y, pin.y + dy) };

const dotBox = (pin: { x: number; y: number }): Box => ({ left: pin.x - DOT, right: pin.x + DOT, top: pin.y - DOT, bottom: pin.y + DOT });

type Choice = { side: PinPlacement["side"]; dy: number };

// `size.right` and `size.bottom` are room that something drawn over the map covers; `blocked` are
// smaller boxes over it (the zoom buttons) that no dot or label may sit under. `margin` is the least
// distance from a label to the edge of that room (4 px unless set).
export type PinArea = { w: number; h: number; right?: number; bottom?: number; top?: number; blocked?: Box[]; margin?: number;
  // How wide a label is drawn, when the page knows better than the generous estimate.
  width?: (name: string) => number;
  // Also try labels straight above or below their dot (for a narrow map).
  center?: boolean };

// Whether a beach's point is on the part of the map the visitor can see and use.
export const isUsable = (point: { x: number; y: number }, size: PinArea) =>
  point.x >= 0 && point.y >= (size.top ?? 0) && point.x <= size.w - (size.right ?? 0) && point.y <= size.h - (size.bottom ?? 0)
  && !(size.blocked ?? []).some((box) => overlaps(dotBox(point), box));

// `prefer: "left"` hangs labels on the west (ocean) side of a Pacific beach when there is room.
export function placePins(pins: PinInput[], size: PinArea, prefer?: "left"): Record<string, PinPlacement> {
  return layoutLabels(pins, size, prefer).placed;
}

// The same, saying whether every label found a clean place (inside the room, clear of the others).
export function layoutLabels(pins: PinInput[], size: PinArea, prefer?: "left"): { placed: Record<string, PinPlacement>; clean: boolean } {
  const margin = size.margin ?? MARGIN;
  const frame: Box = { left: margin, top: (size.top ?? 0) + margin, right: size.w - (size.right ?? 0) - margin, bottom: size.h - (size.bottom ?? 0) - margin };
  // The most crowded beaches first, so the tightest spots are settled while there is still room.
  const crowd = (pin: PinInput) => pins.filter((other) => other !== pin && Math.hypot(other.x - pin.x, other.y - pin.y) < 140).length;
  const order = [...pins].sort((a, b) => crowd(b) - crowd(a) || a.y - b.y || a.x - b.x);
  const dots = [...pins.map((pin) => ({ id: pin.id, box: dotBox(pin) })),
    ...(size.blocked ?? []).map((box, index) => ({ id: `blocked:${index}`, box }))];

  const candidates = (pin: PinInput, loose = false) => {
    const roomier = prefer === "left" || pin.x > (size.w - (size.right ?? 0)) / 2 ? ["left", "right"] as const : ["right", "left"] as const;
    const sides = SHIFTS.flatMap((dy) => roomier.map((side, rank) => ({ side: side as Choice["side"], dy, cost: Math.abs(dy) / STEP + rank * 0.25 })));
    const centred = size.center || loose ? SHIFTS.filter((dy) => dy !== 0).map((dy) => ({ side: "center" as const, dy, cost: Math.abs(dy) / STEP + 0.5 })) : [];
    return [...sides, ...centred].sort((a, b) => a.cost - b.cost);
  };
  // Dots drawn over this beach's own dot (beaches a few hundred metres apart at this zoom, such as Playa Hermosa
  // and Playa Chaman on a phone) may be crossed by its stem, which hides nothing more; a label never covers them.
  const under = new Map(pins.map((pin) => [pin.id, new Set(pins.filter((other) =>
    other !== pin && Math.hypot(other.x - pin.x, other.y - pin.y) < 2 * DOT).map((other) => other.id))]));
  const isDot = new Set(pins.map((pin) => pin.id));
  // `loose` (only when no clean layout exists): stems neither block nor are kept clear, and a label may come
  // closer to another beach's dot without covering it, so every label can stay on the map and clear of the others.
  const clashes = (pin: PinInput, choice: Choice, taken: { id: string; box: Box }[], loose = false) => {
    const box = labelBox(pin, choice.side, choice.dy, size.width);
    const stem = loose ? null : stemBox(pin, choice.dy);
    return taken.filter((other) => other.id !== pin.id && !(loose && other.id.endsWith(":stem"))
      && (overlaps(box, other.box, loose && isDot.has(other.id) ? 0 : GAP)
        || (stem !== null && !under.get(pin.id)?.has(other.id) && overlaps(stem, other.box)))).length;
  };
  const outside = (pin: PinInput, choice: Choice) => {
    const box = labelBox(pin, choice.side, choice.dy, size.width);
    return Math.max(0, frame.left - box.left) + Math.max(0, box.right - frame.right)
      + Math.max(0, frame.top - box.top) + Math.max(0, box.bottom - frame.bottom);
  };
  const remember = (pin: PinInput, choice: Choice, taken: { id: string; box: Box }[]) => {
    const next = [...taken, { id: `${pin.id}:label`, box: labelBox(pin, choice.side, choice.dy, size.width) }];
    const stem = stemBox(pin, choice.dy);
    return stem ? [...next, { id: `${pin.id}:stem`, box: stem }] : next;
  };

  // The least movement that keeps every label clear and inside the map, searched with a budget.
  const solve = (loose: boolean) => {
    let best: { cost: number; choices: Choice[] } | null = null;
    let nodes = 0;
    const search = (index: number, taken: { id: string; box: Box }[], chosen: Choice[], cost: number) => {
      if (nodes++ > 60000 || (best && cost >= best.cost)) return;
      if (index === order.length) { best = { cost, choices: chosen }; return; }
      const pin = order[index];
      for (const choice of candidates(pin, loose)) {
        if (outside(pin, choice) > 0 || clashes(pin, choice, taken, loose) > 0) continue;
        // Loose layouts weigh long moves more, so a label stays near its own beach rather than another's.
        search(index + 1, remember(pin, choice, taken), [...chosen, { side: choice.side, dy: choice.dy }], cost + (loose ? choice.cost ** 2 : choice.cost));
      }
    };
    search(0, dots, [], 0);
    const found = best as { cost: number; choices: Choice[] } | null;
    return found && Object.fromEntries(order.map((pin, index) => [pin.id, found.choices[index]]));
  };
  const clean = solve(false);
  if (clean) return { placed: clean, clean: true };
  // On the smallest maps (Dominical, Playa Hermosa, Playa Chaman and Pavones on a 320 px phone) labels that
  // can be read and tapped matter more than the stems drawn to them; a label may then also sit above or below its dot.
  const readable = solve(true);
  if (readable) return { placed: readable, clean: false };

  // Not even that (a tiny map): place each label where it hurts least.
  const placed: Record<string, PinPlacement> = {};
  let taken = dots;
  for (const pin of order) {
    const options = candidates(pin).map((choice) => ({ choice, penalty: clashes(pin, choice, taken, true) * 1000 + outside(pin, choice) * 10 + choice.cost }));
    const pick = options.reduce((a, b) => (b.penalty < a.penalty ? b : a)).choice;
    placed[pin.id] = { side: pick.side, dy: pick.dy };
    taken = remember(pin, pick, taken);
  }
  return { placed, clean: false };
}
