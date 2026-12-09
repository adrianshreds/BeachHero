// Public beach geography for the pilot. Outlines are simplified (about 20 m
// tolerance) from OpenStreetMap features retrieved 4 December 2026.
// Data © OpenStreetMap contributors, ODbL: https://www.openstreetmap.org/copyright
// They are estimates, not surveyed boundaries. Points are [latitude, longitude].

export type Point = readonly [number, number];

export type BeachPlace = {
  // The map pin. Public beach or town coordinates only.
  position: { lat: number; lng: number };
  // Absent when no mapped beach clearly matches: the beach is manual-only.
  outline?: readonly Point[];
  source: string;
  // A shorter name for the /map pin when the full one does not fit a phone map; the pin's accessible name,
  // the list and the headings keep the full name.
  mapLabel?: string;
};

export const BEACH_PLACES: Record<string, BeachPlace> = {
  dominical: {
    position: { lat: 9.25022, lng: -83.862 }, source: "OpenStreetMap relation 13566222",
    outline: [[9.25324, -83.8674], [9.25292, -83.86734], [9.24666, -83.85659], [9.24763, -83.85821], [9.24807, -83.85845],
      [9.2482, -83.85912], [9.25307, -83.86697], [9.25377, -83.86696], [9.25366, -83.86735]],
  },
  pavones: {
    position: { lat: 8.39513, lng: -83.13609 }, source: "OpenStreetMap way 138761614",
    outline: [[8.39063, -83.13916], [8.39246, -83.13872], [8.39337, -83.13735], [8.39357, -83.13631], [8.39384, -83.1363],
      [8.39424, -83.13743], [8.39494, -83.13749], [8.39548, -83.13703], [8.3964, -83.13465], [8.39701, -83.13403],
      [8.39809, -83.13339], [8.39951, -83.13302], [8.39964, -83.13323], [8.39706, -83.13468], [8.3954, -83.13764],
      [8.39343, -83.13857]],
  },
  "santa-teresa": {
    position: { lat: 9.64381, lng: -85.17157 }, source: "OpenStreetMap way 503227829",
    outline: [[9.6497, -85.17799], [9.64889, -85.17636], [9.64552, -85.17255], [9.64097, -85.16773], [9.63756, -85.16544],
      [9.63771, -85.16516], [9.63855, -85.16536], [9.63983, -85.1663], [9.64465, -85.17074], [9.64746, -85.17384],
      [9.64826, -85.17518], [9.64932, -85.1761], [9.65006, -85.17786]],
  },
  tamarindo: {
    // The relation's label point is inland of the sand, so the pin sits on the nearest mapped edge.
    position: { lat: 10.29997, lng: -85.84244 }, source: "OpenStreetMap relation 6905151",
    outline: [[10.2948, -85.85148], [10.29428, -85.8506], [10.29476, -85.84769], [10.2974, -85.84375], [10.30069, -85.84144],
      [10.30569, -85.83856], [10.30673, -85.83761], [10.30759, -85.83619], [10.30715, -85.83881], [10.30681, -85.83947],
      [10.30503, -85.8399], [10.30156, -85.84131], [10.29754, -85.84417], [10.2951, -85.84793], [10.29452, -85.85074]],
  },
  uvita: {
    // Shown as Playa Chaman, the name on the list Adrian supplied; the id stays "uvita" for links, captures and
    // check-ins. The pin is the surf beach
    // south of Uvita, not the village: SINAC's Parque Nacional Marino Ballena map (2015) names this beach
    // "Playa Colonia o Chamán" and puts its surf symbol on the shore just west of the Colonia sector entrance
    // (OSM node 10542035746). The point is the OSM coastline there, about 250 m west of that entrance. It is a
    // beach break whose peaks move with the sand, so read it as the stretch (about ±500 m), not a surveyed peak.
    // OSM's only sand outline here, relation 13511257 "Playa Colonia", runs from north of Bahía round the tombolo
    // (about 9.144 to 9.165 N), so it also covers the separate Playa Uvita shore. Too wide for this surf beach,
    // so the beach stays manual-only for location suggestions, as before.
    position: { lat: 9.15132, lng: -83.73958 },
    source: "OpenStreetMap coastline way 1009167810; SINAC Marino Ballena public-use map (surf, sector Colonia)",
  },
  "playa-hermosa-osa-peninsula-r14207463": {
    // Playa Hermosa between Dominical and Playa Chaman, the catalogue beach of the same id (src/data/surf-spots):
    // the pin is the catalogue's own point, so the map, the list and the catalogue agree. No outline: like
    // Playa Chaman it is manual-only for location suggestions. Its full name runs off a 390 px phone map, and
    // /map has no other Playa Hermosa, so the pin shows the short name.
    position: { lat: 9.18141, lng: -83.76893 }, source: "OpenStreetMap relation 14207463", mapLabel: "Playa Hermosa",
  },
};

// Check-ins, the /map activity page and its location suggestion stay at the six beaches placed here. The
// database enforces the same six (public.beaches.check_in_enabled, 20261215000000_catalogue_beaches.sql and
// 20261216000000_playa_hermosa_osa_check_in.sql); the other catalogue beaches take captures only.
export const isCheckInBeach = (id: string) => Object.hasOwn(BEACH_PLACES, id);
