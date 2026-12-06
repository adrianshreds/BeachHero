import { loopbackOrigin } from "../loopback-policy.ts";

export function getPublicSupabaseUrl(): string {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL is not configured");
  }
  const origin = loopbackOrigin(url, "NEXT_PUBLIC_SUPABASE_URL");
  if (new URL(origin).hostname !== "127.0.0.1" || !new URL(origin).port) {
    throw new Error("Use the disposable Supabase gateway on IPv4 loopback");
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
