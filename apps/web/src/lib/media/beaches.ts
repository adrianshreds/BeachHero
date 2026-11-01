import { getAllBeaches } from "@/data/beaches";
import { createClient } from "@/lib/supabase/server";

export type StudioBeach = {
  id: string;
  name: string;
  slug: string;
  timezone: string;
};

/** Prefer live public beaches; fall back to sample catalog only when DB is empty. */
export async function listStudioBeaches(): Promise<StudioBeach[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("beaches")
    .select("id, name, slug, timezone")
    .eq("is_public", true)
    .order("name");

  if (data && data.length > 0) {
    return data;
  }

  return getAllBeaches()
    .filter((b) => b.status === "active")
    .map((b) => ({
      id: b.id,
      name: b.name,
      slug: b.slug,
      timezone: "America/Los_Angeles",
    }));
}
