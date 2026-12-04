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
function publicCaptures(supabase: SupabaseClient) {
  return supabase
    .from("media")
    .select("id, kind, caption, captured_on, beaches!inner(name)")
    .eq("status", "published")
    .is("deleting_at", null)
    .order("captured_on", { ascending: false })
    .order("published_at", { ascending: false })
    .order("id", { ascending: false });
}

export async function latestCaptures(supabase: SupabaseClient) {
  // Keep the gallery entry usable even when the discovery upstream hangs.
  const deadline = AbortSignal.timeout(4_000);
  const { data, error } = await publicCaptures(supabase).limit(LANDING_LIMIT).abortSignal(deadline);
  if (error) return { captures: [], failed: true, heroPhoto: undefined };

  const captures = (data ?? []) as unknown as LandingCapture[];
  let heroPhoto = captures.find((capture) => capture.kind === "photo");
  // Six clips may fill the list even though an older public photo is available.
  if (!heroPhoto && captures.length === LANDING_LIMIT) {
    const { data: photo } = await publicCaptures(supabase).eq("kind", "photo")
      .limit(1).abortSignal(deadline).maybeSingle();
    heroPhoto = (photo ?? undefined) as LandingCapture | undefined;
  }
  return { captures, failed: false, heroPhoto };
}
