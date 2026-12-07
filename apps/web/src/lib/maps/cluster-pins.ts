// At world and regional zooms the beaches are a few pixels apart and their labels cannot work, so
// beaches whose dots are closer than `distance` (their 44 px targets plus a margin) merge into one
// marker, recomputed whenever the map moves. From `labelZoom` on, the label layout (place-pins.ts)
// keeps every label apart with leader lines, so each beach has its own button again.
export type ClusterInput = { id: string; x: number; y: number };
export type Cluster = { ids: string[]; x: number; y: number };

export const CLUSTER_DISTANCE = 56;
export const LABEL_ZOOM = 6;

export function clusterPins(points: ClusterInput[], zoom: number,
  { distance = CLUSTER_DISTANCE, labelZoom = LABEL_ZOOM }: { distance?: number; labelZoom?: number } = {}) {
  const singles: string[] = [];
  const clusters: Cluster[] = [];
  if (zoom >= labelZoom) return { singles: points.map(({ id }) => id), clusters };
  // Single-link grouping: a beach joins a group when it is close to any member.
  const parent = points.map((_, index) => index);
  const root = (index: number): number => (parent[index] === index ? index : (parent[index] = root(parent[index])));
  for (let a = 0; a < points.length; a++) {
    for (let b = a + 1; b < points.length; b++) {
      if (Math.hypot(points[a].x - points[b].x, points[a].y - points[b].y) < distance) parent[root(b)] = root(a);
    }
  }
  const groups = new Map<number, ClusterInput[]>();
  points.forEach((point, index) => groups.set(root(index), [...(groups.get(root(index)) ?? []), point]));
  for (const members of groups.values()) {
    if (members.length === 1) { singles.push(members[0].id); continue; }
    clusters.push({
      ids: members.map(({ id }) => id),
      x: members.reduce((sum, { x }) => sum + x, 0) / members.length,
      y: members.reduce((sum, { y }) => sum + y, 0) / members.length,
    });
  }
  return { singles, clusters };
}

// Costa Rica, generously: the name goes on a marker only when every beach in it lies inside.
const COSTA_RICA = { north: 11.3, south: 8.0, west: -86.0, east: -82.5 };
export const inCostaRica = ({ lat, lng }: { lat: number; lng: number }) =>
  lat <= COSTA_RICA.north && lat >= COSTA_RICA.south && lng >= COSTA_RICA.west && lng <= COSTA_RICA.east;

// When the labels of the beaches on their own cannot all be laid out cleanly (a narrow phone map with
// the question card along its top), the two closest markers merge into a smaller group; pressing it
// zooms in to its beaches (UI-SPEC 3.3: a second press is acceptable on a phone). `points` are the
// beaches' screen points.
export type Group = Cluster & { sub?: boolean };
// `keep`: beaches that keep their own buttons whatever the crowding (an open player's, a near view's).
export function mergeClosest(singles: string[], groups: Group[], points: Record<string, { x: number; y: number }>,
  keep: string | readonly string[] = []) {
  const kept = typeof keep === "string" ? [keep] : keep;
  const items: Group[] = [...singles.map((id) => ({ ids: [id], x: points[id].x, y: points[id].y })), ...groups];
  let best: [number, number] | null = null;
  let shortest = Infinity;
  for (let a = 0; a < items.length; a++) {
    for (let b = a + 1; b < items.length; b++) {
      // Two groups never merge: at least one side is a beach with its own label.
      if (items[a].ids.length > 1 && items[b].ids.length > 1) continue;
      if (kept.some((id) => items[a].ids.includes(id) || items[b].ids.includes(id))) continue;
      const distance = Math.hypot(items[a].x - items[b].x, items[a].y - items[b].y);
      if (distance < shortest) { shortest = distance; best = [a, b]; }
    }
  }
  if (!best) return { singles, groups };
  const ids = [...items[best[0]].ids, ...items[best[1]].ids];
  const merged: Group = {
    ids, sub: true,
    x: ids.reduce((sum, id) => sum + points[id].x, 0) / ids.length,
    y: ids.reduce((sum, id) => sum + points[id].y, 0) / ids.length,
  };
  const rest = items.filter((_, index) => index !== best[0] && index !== best[1]);
  return {
    singles: rest.filter((item) => item.ids.length === 1 && !groups.includes(item)).map((item) => item.ids[0]),
    groups: [...rest.filter((item) => item.ids.length > 1 || groups.includes(item)), merged],
  };
}

// Merges the closest markers until `layout` says every label is clean, or until no merge is left to
// make (a lone beach whose label cannot be placed keeps its button; the loop never repeats a layout).
export function mergeUntilClean<L extends { clean: boolean }>(singles: string[], groups: Group[],
  points: Record<string, { x: number; y: number }>, layout: (singles: string[], groups: Group[]) => L, keep: string | readonly string[] = []) {
  let grouping = { singles, groups };
  let labels = layout(singles, groups);
  const firstClean = labels.clean;
  while (!labels.clean) {
    const next = mergeClosest(grouping.singles, grouping.groups, points, keep);
    if (next.singles.length >= grouping.singles.length) break;
    grouping = next;
    labels = layout(next.singles, next.groups);
  }
  return { ...grouping, labels, firstClean };
}
