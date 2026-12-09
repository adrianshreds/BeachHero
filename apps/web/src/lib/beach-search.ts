// Matching for the home page's beach search. Case, accents and punctuation do not count ("rio claro" finds
// Punta Río Claro, "ollies" finds Ollie's Point), and each word typed must appear in the beach's name or place
// line, in any order and at its own place in that text. "hermosa osa" therefore finds only Playa Hermosa - Osa
// Peninsula: the "osa" inside "Hermosa" is already taken by the first word.

export const normalizeSearch = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/['’`]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The words of a query, longest first; none for a blank query. */
export const searchWords = (query: string) => {
  const text = normalizeSearch(query);
  return text ? text.split(" ").sort((a, b) => b.length - a.length) : [];
};

/** Whether every word sits somewhere in `texts` without sharing letters with another word. */
export function matchesSearch(words: string[], texts: string[]) {
  const haystack = normalizeSearch(texts.join(" "));
  const taken: [number, number][] = [];
  return words.every((word) => {
    for (let at = haystack.indexOf(word); at !== -1; at = haystack.indexOf(word, at + 1)) {
      const end = at + word.length;
      if (taken.some(([start, stop]) => at < stop && start < end)) continue;
      taken.push([at, end]);
      return true;
    }
    return false;
  });
}
