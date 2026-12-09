import type { Db } from "@/lib/db/types";
import { DEFAULT_LOCALE, intlLocale, type Locale } from "./i18n/locale.ts";

export type Beach = { id: string; name: string };

// One fixed alphabetical order for the 59 beaches in every picker, whatever the database collation or the reader's
// language: case and accents are ignored ("Punta Río Claro" sits with the other "Punta" names), the id breaks ties.
const byName = new Intl.Collator("en", { sensitivity: "base", numeric: true });
export const sortBeaches = <T extends Beach>(beaches: readonly T[]): T[] =>
  [...beaches].sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

export async function listBeaches(db: Db): Promise<Beach[]> {
  const { data, error } = await db.query<Beach>("select id, name from public.beaches order by name");
  if (error) throw new Error(`Could not load beaches: ${error.message}`);
  return sortBeaches(data ?? []);
}

export function formatDate(iso: string, locale: Locale = DEFAULT_LOCALE): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(intlLocale(locale), {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
