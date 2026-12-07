// Chooses which side of its dot each beach label hangs on, and whether it moves up or down,
// so that no two labels or dots overlap and every label stays inside the map. Pure: it works
// from the pixel points the map reports, so it adapts to a phone, a desktop and a zoomed map.
export type PinPlacement = { side: "left" | "right"; dy: number };
export type PinInput = { id: string; name: string; x: number; y: number };

export const PIN_HEIGHT = 44;
const GAP = 8;
const MARGIN = 4;
// From the dot's center to the label's near edge (the dot is 14px wide).
const OFFSET = 11;
const DOT = 9;
const STEP = PIN_HEIGHT + GAP;
const SHIFTS = [0, -STEP, STEP, -2 * STEP, 2 * STEP, -3 * STEP, 3 * STEP, -4 * STEP, 4 * STEP];

type Box = { left: number; top: number; right: number; bottom: number };

// A generous width for a 13px semibold label with padding and room for the selection tick.
export function labelWidth(name: string) {
  return Math.min(190, Math.round(name.length * 7 + 40));
}

const overlaps = (a: Box, b: Box, gap = 0) =>
  a.left < b.right + gap && b.left < a.right + gap && a.top < b.bottom + gap && b.top < a.bottom + gap;

function labelBox(pin: PinInput, side: "left" | "right", dy: number): Box {
  const width = labelWidth(pin.name);
  const left = side === "right" ? pin.x + OFFSET : pin.x - OFFSET - width;
  const top = pin.y + dy - PIN_HEIGHT / 2;
  return { left, top, right: left + width, bottom: top + PIN_HEIGHT };
}

const stemBox = (pin: PinInput, dy: number): Box | null =>
  dy === 0 ? null : { left: pin.x - 1, right: pin.x + 1, top: Math.min(pin.y, pin.y + dy), bottom: Math.max(pin.y, pin.y + dy) };

const dotBox = (pin: PinInput): Box => ({ left: pin.x - DOT, right: pin.x + DOT, top: pin.y - DOT, bottom: pin.y + DOT });

type Choice = { side: "left" | "right"; dy: number };

// `size.right` and `size.bottom` are room that something drawn over the map covers.
export type PinArea = { w: number; h: number; right?: number; bottom?: number };

// Whether a beach's point is on the part of the map the visitor can see and use.
export const isUsable = (point: { x: number; y: number }, size: PinArea) =>
  point.x >= 0 && point.y >= 0 && point.x <= size.w - (size.right ?? 0) && point.y <= size.h - (size.bottom ?? 0);

export function placePins(pins: PinInput[], size: PinArea): Record<string, PinPlacement> {
  const frame: Box = { left: MARGIN, top: MARGIN, right: size.w - (size.right ?? 0) - MARGIN, bottom: size.h - (size.bottom ?? 0) - MARGIN };
  // The most crowded beaches first, so the tightest spots are settled while there is still room.
  const crowd = (pin: PinInput) => pins.filter((other) => other !== pin && Math.hypot(other.x - pin.x, other.y - pin.y) < 140).length;
  const order = [...pins].sort((a, b) => crowd(b) - crowd(a) || a.y - b.y || a.x - b.x);
  const dots = pins.map((pin) => ({ id: pin.id, box: dotBox(pin) }));

  const candidates = (pin: PinInput) => {
    const roomier = pin.x > (size.w - (size.right ?? 0)) / 2 ? ["left", "right"] as const : ["right", "left"] as const;
    return SHIFTS.flatMap((dy) => roomier.map((side, rank) => ({ side, dy, cost: Math.abs(dy) / STEP + rank * 0.25 })))
      .sort((a, b) => a.cost - b.cost);
  };
  const clashes = (pin: PinInput, choice: Choice, taken: { id: string; box: Box }[]) => {
    const box = labelBox(pin, choice.side, choice.dy);
    const stem = stemBox(pin, choice.dy);
    return taken.filter((other) => other.id !== pin.id && (overlaps(box, other.box, GAP) || (stem !== null && overlaps(stem, other.box)))).length;
  };
  const outside = (pin: PinInput, choice: Choice) => {
    const box = labelBox(pin, choice.side, choice.dy);
    return Math.max(0, frame.left - box.left) + Math.max(0, box.right - frame.right)
      + Math.max(0, frame.top - box.top) + Math.max(0, box.bottom - frame.bottom);
  };
  const remember = (pin: PinInput, choice: Choice, taken: { id: string; box: Box }[]) => {
    const next = [...taken, { id: `${pin.id}:label`, box: labelBox(pin, choice.side, choice.dy) }];
    const stem = stemBox(pin, choice.dy);
    return stem ? [...next, { id: `${pin.id}:stem`, box: stem }] : next;
  };

  // The least movement that keeps every label clear and inside the map, searched with a budget.
  let best: { cost: number; choices: Choice[] } | null = null;
  let nodes = 0;
  const search = (index: number, taken: { id: string; box: Box }[], chosen: Choice[], cost: number) => {
    if (nodes++ > 60000 || (best && cost >= best.cost)) return;
    if (index === order.length) { best = { cost, choices: chosen }; return; }
    const pin = order[index];
    for (const choice of candidates(pin)) {
      if (outside(pin, choice) > 0 || clashes(pin, choice, taken) > 0) continue;
      search(index + 1, remember(pin, choice, taken), [...chosen, { side: choice.side, dy: choice.dy }], cost + choice.cost);
    }
  };
  search(0, dots, [], 0);
  const found = best as { cost: number; choices: Choice[] } | null;
  if (found) return Object.fromEntries(order.map((pin, index) => [pin.id, found.choices[index]]));

  // No clean layout exists (a tiny map): place each label where it hurts least.
  const placed: Record<string, PinPlacement> = {};
  let taken = dots;
  for (const pin of order) {
    const options = candidates(pin).map((choice) => ({ choice, penalty: clashes(pin, choice, taken) * 1000 + outside(pin, choice) * 10 + choice.cost }));
    const pick = options.reduce((a, b) => (b.penalty < a.penalty ? b : a)).choice;
    placed[pin.id] = { side: pick.side, dy: pick.dy };
    taken = remember(pin, pick, taken);
  }
  return placed;
}
