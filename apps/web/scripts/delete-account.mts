// Usage (operator only, never shipped to the browser):
//   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
//     npm run delete-account -- <user-uuid>
import { createClient } from "@supabase/supabase-js";
import { loopbackOrigin } from "./lib/integration-url-policy.mts";
import { pinnedFetch } from "../src/lib/loopback-policy.ts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const userId = process.argv[2] ?? "";
if (!url || !serviceKey || !userId) {
  console.error("Usage: npm run delete-account -- <user-uuid>  (needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY)");
  process.exit(2);
}
const origin = loopbackOrigin(url, "NEXT_PUBLIC_SUPABASE_URL");
if (!new URL(origin).port || new URL(origin).port === "54321") throw new Error("Use the disposable preview only");
const admin = createClient(origin, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: pinnedFetch(origin) },
});
const report = await deleteAccountAndMedia(admin, userId);
console.log(JSON.stringify(report));
