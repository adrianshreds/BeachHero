import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";

// The lifecycle and gallery fixtures need real user sessions without sending
// mail. The photographer browser test separately verifies delivery and PKCE.
export async function signInFixtureByEmail(admin: SupabaseClient, client: SupabaseClient, email: string) {
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  assert.ifError(link.error);
  assert.ok(link.data.properties);
  const auth = await client.auth.verifyOtp({ type: "magiclink", token_hash: link.data.properties.hashed_token });
  assert.ifError(auth.error);
  assert.ok(auth.data.session);
}
