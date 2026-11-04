/**
 * Server-only HERO-19 retention purge for footage_search_requests.
 * Hosted scheduling is HERO-22 — run manually / from trusted ops for now.
 *
 *   npm run ops:purge-search-retention
 *
 * Requires SUPABASE_SERVICE_ROLE_KEY (never a browser key).
 */
import { createClient } from "@supabase/supabase-js";

const url =
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!serviceKey) {
  console.error("SUPABASE_SERVICE_ROLE_KEY is required");
  process.exit(1);
}

const asOf = process.env.PURGE_AS_OF ?? new Date().toISOString();
const admin = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const { data, error } = await admin.rpc("purge_footage_search_retention", {
  p_as_of: asOf,
});

if (error) {
  console.error("purge_footage_search_retention failed:", error.message);
  process.exit(1);
}

console.log(JSON.stringify(data, null, 2));
