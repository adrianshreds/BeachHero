import { createClient } from "@/lib/supabase/server";

export type StudioBeach = {
  id: string;
  name: string;
  slug: string;
  timezone: string;
};

export type StudioBeachesResult =
  | { ok: true; beaches: StudioBeach[] }
  | { ok: false; beaches: []; message: string };

/**
 * Authenticated studio upload destinations must come from live public.beaches.
 * Never fall back to sample/catalog IDs (wrong UUIDs / timezones).
 */
export async function listStudioBeaches(): Promise<StudioBeachesResult> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("beaches")
      .select("id, name, slug, timezone")
      .eq("is_public", true)
      .order("name");

    if (error) {
      return {
        ok: false,
        beaches: [],
        message:
          "Beach directory is temporarily unavailable. Try again shortly — sample beaches are not offered for uploads.",
      };
    }

    if (!data || data.length === 0) {
      return {
        ok: false,
        beaches: [],
        message:
          "No public beaches are configured in Supabase yet. Seed local beaches or wait for catalog sync before uploading.",
      };
    }

    return { ok: true, beaches: data };
  } catch {
    return {
      ok: false,
      beaches: [],
      message:
        "Beach directory could not be loaded. Uploads stay disabled until live beaches are available.",
    };
  }
}
