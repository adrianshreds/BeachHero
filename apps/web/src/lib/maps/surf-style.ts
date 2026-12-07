// Base-map styling for the surf-beach map: Coastal palette, no points of interest,
// businesses, transit, roads or town labels, so the beach markers are the only
// places that stand out. Styling by JSON works on the raster map. A Map ID (cloud
// styling) would need the Google Cloud console, so none is used. The markers are
// HTML buttons the page draws itself (see use-surf-map.ts).
export type MapStyle = { featureType?: string; elementType?: string; stylers: Record<string, string | number>[] };

// Colors are the Coastal tokens in globals.css: teal #4ecdc4, slate #556270, seafoam
// #c7f9cc, surface #eff3f2, paper #fbfcfa, ink #1f323b, line #b8c8c3.
const WATER = "#bfe9e5";   // teal mixed 37% into paper
const LAND = "#eff3f2";    // surface
const LAND_DETAIL = "#e2eee9";
const OUTLINE = "#b8c8c3"; // line
const INK = "#1f323b";
const SLATE = "#556270";

export const SURF_MAP_STYLE: MapStyle[] = [
  { elementType: "geometry", stylers: [{ color: LAND }] },
  { elementType: "labels.icon", stylers: [{ visibility: "off" }] },
  { elementType: "labels.text.fill", stylers: [{ color: SLATE }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#fbfcfa" }, { weight: 3 }] },
  { featureType: "landscape.natural", elementType: "geometry", stylers: [{ color: LAND_DETAIL }] },
  { featureType: "landscape.man_made", stylers: [{ visibility: "off" }] },
  // Only the country and its provinces keep a name; every place name below them is hidden.
  { featureType: "administrative", elementType: "geometry.stroke", stylers: [{ color: OUTLINE }] },
  { featureType: "administrative.locality", stylers: [{ visibility: "off" }] },
  { featureType: "administrative.neighborhood", stylers: [{ visibility: "off" }] },
  { featureType: "administrative.land_parcel", stylers: [{ visibility: "off" }] },
  { featureType: "poi", stylers: [{ visibility: "off" }] },
  { featureType: "transit", stylers: [{ visibility: "off" }] },
  { featureType: "road", stylers: [{ visibility: "off" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: WATER }] },
  { featureType: "water", elementType: "labels.text.fill", stylers: [{ color: INK }] },
];

// The Pacific coast of Costa Rica around the surf beaches. The map cannot be dragged away from it.
export const SURF_MAP_BOUNDS = { north: 11.0, south: 7.6, east: -82.4, west: -86.6 };

// Room kept around the five beaches when the map fits them: a little at the sides (labels hang
// inward from the points) and, on wider maps, on the right for Google's zoom control. A very narrow
// phone gives up the zoom control's room so the labels have somewhere to go.
export function fitPadding(width: number) {
  return width < 340 ? { top: 36, right: 24, bottom: 36, left: 24 } : { top: 36, right: 52, bottom: 36, left: 28 };
}
