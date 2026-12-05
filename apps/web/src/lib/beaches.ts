import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_LOCALE, intlLocale, type Locale } from "./i18n/locale.ts";

export type Beach = { id: string; name: string };

export async function listBeaches(supabase: SupabaseClient): Promise<Beach[]> {
  const { data, error } = await supabase.from("beaches").select("id, name").order("name");
  if (error) throw new Error(`Could not load beaches: ${error.message}`);
  return data ?? [];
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
