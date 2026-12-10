// Clips at all 59 beaches: the five pilot beaches plus the 54 placed catalogue spots are BeachHero beaches.
// db/tests/catalogue_beaches.sql checks the database side; this checks the migration against the shipped catalogue.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { sortBeaches } from "../src/lib/beaches.ts";
import { BEACH_PLACES, isCheckInBeach } from "../src/lib/beach-geography.ts";
import { LANDING_BEACH_IDS, PLAYA_HERMOSA_OSA_ID } from "../src/lib/landing-beach.ts";
import { SURF_SPOTS } from "../src/lib/maps/surf-spots.ts";

const catalogue = JSON.parse(readFileSync(new URL("../src/data/surf-spots/cr-pacific.json", import.meta.url), "utf8"));
const fold = (name: string) => name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/^playa\s+/, "").trim();

// The 54 placed spots are BeachHero beaches (20261215000000_catalogue_beaches.sql). Their ids and names are frozen
// there; this fails if the catalogue and the migration drift apart, or if any other migration or the seed adds spots.
const CATALOGUE_MIGRATION = "20261215000000_catalogue_beaches.sql";
// The one later migration that names a spot: it switches check-ins on for Playa Hermosa - Osa Peninsula, data only.
const HERMOSA_CHECK_IN_MIGRATION = "20261216000000_playa_hermosa_osa_check_in.sql";
// Check-ins at every beach: data only, and it names no spot (the loop over the other migrations checks that).
const ALL_BEACHES_CHECK_IN_MIGRATION = "20261219000000_all_beaches_check_in.sql";
const statementsOf = (name: string) => readFileSync(new URL(`../../../db/migrations/${name}`, import.meta.url), "utf8")
  .replace(/^\s*--.*$/gm, "").trim().replace(/\s+/g, " ");
const sqlRows = (sql: string) => [...sql.matchAll(/^\s*\('([a-z0-9-]+)', '((?:[^']|'')+)'\),?$/gm)].map(([, id, name]) => ({ id, name: name.replaceAll("''", "'") }));

test("catalogue beaches: the migration adds exactly the 54 placed spots, by stable id and reviewed name", () => {
  const db = new URL("../../../db/", import.meta.url);
  const sql = readFileSync(new URL(`migrations/${CATALOGUE_MIGRATION}`, db), "utf8");
  const rows = sqlRows(sql.slice(sql.indexOf("insert into public.beaches"), sql.indexOf("on conflict (id) do nothing")));
  assert.deepEqual(rows, catalogue.spots.map(({ id, name }: { id: string; name: string }) => ({ id, name })));
  assert.deepEqual(rows, SURF_SPOTS.map(({ id, name }) => ({ id, name })));
  assert.equal(rows.length, 54);
  for (const { id, name } of rows) {
    assert.match(id, /^[a-z0-9-]{2,40}$/, id);
    assert.ok(name.length >= 2 && name.length <= 80, name);
  }
  // The five pilot beaches keep their ids and the names the database already has.
  const pilot = catalogue.linked_beaches.map(({ beach, name }: { beach: string; name: string }) => `${beach}=${name}`).sort();
  assert.deepEqual(pilot, ["dominical=Dominical", "pavones=Pavones", "santa-teresa=Santa Teresa", "tamarindo=Tamarindo", "uvita=Playa Chaman"]);
  // 59 ids, no overlap, no two names alike once case, accents and punctuation are ignored, no unplaced entry.
  const ids = [...LANDING_BEACH_IDS, ...rows.map(({ id }) => id)];
  assert.equal(new Set(ids).size, 59);
  const names = [...catalogue.linked_beaches, ...rows].map(({ name }: { name: string }) => fold(name).replace(/[^a-z0-9]+/g, ""));
  assert.equal(new Set(names).size, 59);
  const statements = sql.replace(/^\s*--.*$/gm, "");
  for (const { name } of catalogue.unresolved) assert.ok(!statements.includes(name), `${name} stays unplaced`);
  assert.match(statements, /on conflict \(id\) do nothing;/);
  // Outside the replaced function bodies (save_check_in keeps clearing expired check-ins), nothing is removed or granted.
  assert.doesNotMatch(statements.replace(/\$\$[\s\S]*?\$\$/g, ""), /\b(delete from|drop |truncate|grant (insert|update|delete|all))/i, "additive only");
  assert.doesNotMatch(statements, /\b(lat|lng|latitude|longitude|position)\b\s*(,|\))/i, "no coordinates in the database");
  for (const name of readdirSync(new URL("migrations/", db)).filter((file) => file !== CATALOGUE_MIGRATION)) {
    const other = readFileSync(new URL(`migrations/${name}`, db), "utf8");
    const allowed = name === HERMOSA_CHECK_IN_MIGRATION ? PLAYA_HERMOSA_OSA_ID : null;
    for (const spot of SURF_SPOTS) assert.ok(spot.id === allowed || !other.includes(spot.id), `${name}: ${spot.id}`);
  }
  const seed = readFileSync(new URL("seed.sql", db), "utf8");
  for (const spot of SURF_SPOTS) assert.ok(!seed.includes(spot.id), `seed.sql: ${spot.id}`);
});

test("check-ins at all 59 beaches: the six placed beaches and every catalogue spot, and nothing else", () => {
  assert.deepEqual(Object.keys(BEACH_PLACES).sort(), [...LANDING_BEACH_IDS].sort());
  for (const id of LANDING_BEACH_IDS) assert.ok(isCheckInBeach(id), id);
  for (const { id } of SURF_SPOTS) assert.ok(isCheckInBeach(id), id);
  const ids = new Set([...LANDING_BEACH_IDS, ...SURF_SPOTS.map(({ id }) => id)]);
  assert.equal(ids.size, 59);
  assert.ok([...ids].every(isCheckInBeach));
  // Its pin is the catalogue's own point: one place, one beach.
  assert.deepEqual(BEACH_PLACES[PLAYA_HERMOSA_OSA_ID].position, SURF_SPOTS.find(({ id }) => id === PLAYA_HERMOSA_OSA_ID)?.position);
  assert.equal(BEACH_PLACES[PLAYA_HERMOSA_OSA_ID].outline, undefined, "manual-only, no outline");
  // The migration that switched it on first stays data only, for that one row, and only while it is off.
  assert.equal(statementsOf(HERMOSA_CHECK_IN_MIGRATION), `update public.beaches set check_in_enabled = true where id = '${PLAYA_HERMOSA_OSA_ID}' and not check_in_enabled;`);
  // The one that switches on the rest is data only too, touches only rows that are off, and names no beach.
  assert.equal(statementsOf(ALL_BEACHES_CHECK_IN_MIGRATION), "update public.beaches set check_in_enabled = true where not check_in_enabled;");
  for (const id of ["toString", "constructor", "__proto__", "caldera-jetty", ""]) assert.ok(!isCheckInBeach(id), id);
});

test("pickers list the 59 beaches once, in one order for every language and database collation", () => {
  const beaches = [
    ...catalogue.linked_beaches.map(({ beach, name }: { beach: string; name: string }) => ({ id: beach, name })),
    ...SURF_SPOTS.map(({ id, name }) => ({ id, name })),
  ];
  const sorted = sortBeaches(beaches);
  assert.equal(sorted.length, 59);
  assert.equal(new Set(sorted.map(({ id }) => id)).size, 59);
  // Any input order, including the database's, gives the same list.
  assert.deepEqual(sortBeaches([...beaches].reverse()), sorted);
  assert.deepEqual(sortBeaches([...beaches].sort((a, b) => (a.id < b.id ? 1 : -1))), sorted);
  const names = sorted.map(({ name }) => name);
  for (let i = 1; i < names.length; i++) assert.ok(names[i - 1].localeCompare(names[i], "en", { sensitivity: "base" }) <= 0, `${names[i - 1]} before ${names[i]}`);
  // Accents and case do not move a beach: Punta Río Claro sits between Punta Dominical and the rest by its letters.
  assert.ok(names.indexOf("Punta Dominical") < names.indexOf("Punta Río Claro") && names.indexOf("Punta Río Claro") < names.indexOf("Quepos Jetty"));
  assert.deepEqual(names.slice(names.indexOf("Playa Hermosa"), names.indexOf("Playa Hermosa") + 3),
    ["Playa Hermosa", "Playa Hermosa - Osa Peninsula", "Playa Hermosa South"]);
  for (const name of ["Dominical", "Pavones", "Playa Chaman", "Santa Teresa", "Tamarindo", "Punta Burica", "Nosara"]) assert.ok(names.includes(name), name);
  // A tie on the name (never in the catalogue) is broken by the id, so the order never depends on the input.
  assert.deepEqual(sortBeaches([{ id: "b", name: "Same" }, { id: "a", name: "same" }]).map(({ id }) => id), ["a", "b"]);
});
