// Where the mini player goes: centred above its beach's dot, clear of the beach's own label, with a
// pointer down to the dot. Near an edge it slides sideways just enough to stay inside `box` (the part of
// the map that is on screen); without room above it goes below; it never covers an `avoid` box (the
// zoom buttons, the question card). Pure, in map pixels.
export type Box = { left: number; top: number; right: number; bottom: number };
// `fits` is false when no position kept clear of everything: the popover then stays inside the box
// on the roomier side and may cover an `avoid` box.
export type PopoverPlacement = { left: number; top: number; placement: "above" | "below"; pointer: number; reach: number; fits: boolean };

const DOT = 7;
const GAP = 10;
// Placed past something in the way, the popover keeps this much air: a rounded height never touches it.
const CLEAR = 2;
// The pointer stays this far from the popover's corners (its rounded border).
export const POINTER_INSET = 12;

const intersects = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

export function placePopover({ anchor, size, box, own, avoid = [] }: {
  anchor: { x: number; y: number };
  size: { w: number; h: number };
  box: Box;
  // The beach's label: the popover never covers its own pin.
  own?: Box;
  avoid?: Box[];
}): PopoverPlacement {
  const w = Math.min(size.w, box.right - box.left);
  const ownTop = Math.min(anchor.y - DOT, own?.top ?? Infinity);
  const ownBottom = Math.max(anchor.y + DOT, own?.bottom ?? -Infinity);
  const tops = { above: ownTop - GAP - size.h, below: ownBottom + GAP };
  // The left edges to try, nearest to centred first. The box always wins; next comes keeping the
  // pointer on the dot; sliding clear of something the popover must not cover may move the pointer
  // off the dot's line, and the pointer then leans towards the dot.
  const centred = anchor.x - w / 2;
  const inBox = (left: number) => Math.max(box.left, Math.min(box.right - w, left));
  const onDot = (left: number) => inBox(Math.max(anchor.x - (w - POINTER_INSET), Math.min(anchor.x - POINTER_INSET, left)));
  const lefts = (top: number) => {
    const options = [onDot(centred)];
    for (const area of own ? [...avoid, own] : avoid) {
      if (!intersects({ left: options[0], top, right: options[0] + w, bottom: top + size.h }, area)) continue;
      options.push(onDot(area.right), onDot(area.left - w), inBox(area.right), inBox(area.left - w));
    }
    // A slide that leaves the dot outside the popover's width would leave the pointer pointing at nothing.
    const reaches = (left: number) => anchor.x >= left - 0.5 && anchor.x <= left + w + 0.5;
    return [options[0], ...options.slice(1).filter(reaches)].sort((a, b) => Math.abs(a - centred) - Math.abs(b - centred));
  };
  const fits = (top: number, left: number) => {
    const rect = { left, top, right: left + w, bottom: top + size.h };
    return top >= box.top && rect.bottom <= box.bottom && left >= box.left - 0.5 && rect.right <= box.right + 0.5
      && !avoid.some((area) => intersects(rect, area)) && !(own && intersects(rect, own));
  };
  const result = (placement: "above" | "below", top: number, left: number, fits = true): PopoverPlacement => ({
    left, top, placement, fits,
    pointer: Math.max(POINTER_INSET, Math.min(w - POINTER_INSET, anchor.x - left)),
    reach: placement === "above" ? anchor.y - DOT - (top + size.h) : top - (anchor.y + DOT),
  });
  for (const placement of ["above", "below"] as const) {
    // Right next to the pin first, then moved further out past whatever is in the way.
    const base = tops[placement];
    // Beside its own label rather than past it: right at the dot, slid clear of the label.
    const tight = placement === "above" ? anchor.y - DOT - GAP - size.h : anchor.y + DOT + GAP;
    const further = avoid.map((area) => placement === "above" ? Math.min(base, area.top - CLEAR - size.h) : Math.max(base, area.bottom + CLEAR));
    for (const top of [base, tight, ...further.sort((a, b) => Math.abs(a - base) - Math.abs(b - base))]) {
      const left = lefts(top).find((option) => fits(top, option));
      if (left !== undefined) return result(placement, top, left);
    }
  }
  // Neither side has room: take the roomier side and keep the popover inside the box.
  const roomAbove = ownTop - box.top, roomBelow = box.bottom - ownBottom;
  const placement = roomAbove >= roomBelow ? "above" : "below";
  const top = Math.max(box.top, Math.min(box.bottom - size.h, tops[placement]));
  return result(placement, top, lefts(top)[0], false);
}
