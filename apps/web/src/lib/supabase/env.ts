import { environmentOrigin } from "../runtime-policy.ts";

export function getPublicSupabaseUrl(): string {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL is not configured");
  }
  const origin = environmentOrigin(url, "NEXT_PUBLIC_SUPABASE_URL");
  if (origin.startsWith("http:") && !new URL(origin).port) {
    throw new Error("Use a dedicated port for the local Supabase gateway");
  }
  return origin;
}

export function getPublicSupabaseKey(): string {
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!key) {
    throw new Error(
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (or ANON_KEY) is not configured",
    );
  }
  return key;
}
