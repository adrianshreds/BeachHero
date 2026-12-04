import type { SupabaseClient } from "@supabase/supabase-js";

export const LANDING_LIMIT = 6;

export type LandingCapture = {
  id: string;
  kind: "photo" | "clip";
  caption: string | null;
  captured_on: string;
  beaches: { name: string };
};

/**
 * The newest public captures. The filters are explicit because owners and moderators
 * can read drafts and hidden rows through their own session.
 */
export async function latestCaptures(supabase: SupabaseClient) {
  const { data, error } = await supabase
    .from("media")
    .select("id, kind, caption, captured_on, beaches!inner(name)")
    .eq("status", "published")
    .is("deleting_at", null)
    .order("captured_on", { ascending: false })
    .order("published_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(LANDING_LIMIT);
  return { captures: (data ?? []) as unknown as LandingCapture[], failed: Boolean(error) };
}
