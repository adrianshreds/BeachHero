import assert from "node:assert/strict";
import test from "node:test";
import { matchesSearch, normalizeSearch, searchWords } from "../src/lib/beach-search.ts";
import { SURF_SPOTS } from "../src/lib/maps/surf-spots.ts";

// The home list's 59 entries as the page searches them: the five featured beaches by name, then each catalogue
// spot by name and its place line.
const FEATURED = ["Tamarindo", "Santa Teresa", "Dominical", "Playa Chaman", "Pavones"];
const ENTRIES = [
  ...FEATURED.map((name) => ({ name, texts: [name] })),
  ...SURF_SPOTS.map(({ name, area, province, country }) => ({ name,
    texts: [name, country === "PA" ? `${area}, ${province}, Panama` : `${area}, ${province}`] })),
];
const find = (query: string) => ENTRIES.filter(({ texts }) => matchesSearch(searchWords(query), texts)).map(({ name }) => name);

test("beach search: a blank query has no words, and text folds case, accents and punctuation", () => {
  assert.equal(ENTRIES.length, 59);
  assert.deepEqual(searchWords(""), []);
  assert.deepEqual(searchWords("  \t "), []);
  assert.deepEqual(searchWords(" Punta  RÍO-claro "), ["punta", "claro", "rio"]);
  assert.equal(normalizeSearch("Ollie's Point"), "ollies point");
  assert.equal(normalizeSearch("Playa Hermosa - Osa Peninsula"), "playa hermosa osa peninsula");
});

test("beach search: Hermosa tells its three beaches apart, and hermosa osa finds the Osa one", () => {
  assert.deepEqual(find("Hermosa"), ["Playa Hermosa", "Playa Hermosa South", "Playa Hermosa - Osa Peninsula"]);
  assert.deepEqual(find("hermosa osa"), ["Playa Hermosa - Osa Peninsula"]);
  assert.deepEqual(find("OSA hermosa"), ["Playa Hermosa - Osa Peninsula"]);
  assert.deepEqual(find("hermosa south"), ["Playa Hermosa South"]);
  assert.deepEqual(find("herm"), find("Hermosa"));
});

test("beach search: partial, accent-free and place words reach featured beaches and catalogue spots", () => {
  assert.deepEqual(find("tam"), ["Tamarindo"]);
  assert.deepEqual(find("chamán"), ["Playa Chaman"]);
  assert.deepEqual(find("rio claro"), ["Punta Río Claro", "Rio Claro Rivermouth"]);
  assert.deepEqual(find("ollies"), ["Ollie's Point"]);
  assert.deepEqual(find("panama"), ["Punta Burica"]);
  assert.deepEqual(find("nicoya"), ["Nosara", "Guiones", "Samara"]);
  assert.deepEqual(find("jimenez carate"), ["Carate"]);
  assert.deepEqual(find("zzz"), []);
  assert.deepEqual(find("osa osa"), ["Playa Hermosa - Osa Peninsula"], "a repeated word needs two places");
});
