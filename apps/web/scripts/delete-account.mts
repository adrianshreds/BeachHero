// Usage (operator only, never shipped to the browser):
//   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
//     npm run delete-account -- <user-uuid>
import { createClient } from "@supabase/supabase-js";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const userId = process.argv[2] ?? "";
if (!url || !serviceKey || !userId) {
  console.error("Usage: npm run delete-account -- <user-uuid>  (needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY)");
  process.exit(2);
}
const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const report = await deleteAccountAndMedia(admin, userId);
console.log(JSON.stringify(report));
