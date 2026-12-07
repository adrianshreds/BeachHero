// The browser key for the Maps JavaScript API. It is read at request time by the
// server pages and handed to the client map as a prop, so a launcher or host can
// inject it without a rebuild. A dynamic name keeps Next from inlining it at
// build time, which also means the same build runs with or without a key.
export function mapsKey() {
  const name = "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY";
  return process.env[name]?.trim() || null;
}
