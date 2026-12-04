import { existsSync } from "node:fs";

// Decided from the source tree, never from whether a query happens to work.
export const HERO_6_INCLUDED = existsSync(
  new URL("../../../../supabase/migrations/20261204100000_shaka_reactions.sql", import.meta.url));

type Result = { data: unknown; error: { code?: string; message: string } | null };

// With HERO-6 in the tree, a missing or failing guest query is a test failure.
export function requireHighlightRows(result: Result): { media_id: string; shaka_count: number }[] {
  if (result.error || !Array.isArray(result.data)) {
    const reason = result.error ? `${result.error.code ?? "no code"} ${result.error.message}` : "no row list returned";
    throw new Error(`HERO-6 is included, so the guest beach_shaka_highlight query must work. It failed: ${reason}`);
  }
  return result.data;
}
