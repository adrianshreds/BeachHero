// Disposable local/CI fixture. Hosted provision uses a separate operator step.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { signInFixtureByEmail } from "./lib/email-auth.mts";
import { createOriginFetch, loopbackOrigin } from "./lib/integration-url-policy.mts";

const url = loopbackOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", "NEXT_PUBLIC_SUPABASE_URL");
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const output = process.argv[2];
assert.ok(anonKey && serviceKey && output, "Local Supabase keys and an output path are required");
const opts = {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: createOriginFetch(url) },
};
const admin = createClient(url, serviceKey, opts);
const user = createClient(url, anonKey, opts);
const email = `media-reader-${randomUUID()}@example.test`;
const password = `Reader1-${randomUUID()}`;
const created = await admin.auth.admin.createUser({ email, email_confirm: true });
assert.ifError(created.error);
assert.ok(created.data.user);
const id = created.data.user.id;

try {
  await signInFixtureByEmail(admin, user, email);
  const begun = await user.rpc("begin_password_setup");
  assert.equal(begun.data, true, begun.error?.message);
  assert.ifError((await user.auth.updateUser({ password })).error);
  const finished = await user.rpc("finish_password_setup");
  assert.equal(finished.data, true, finished.error?.message);
  assert.ifError((await user.auth.signOut()).error);
  const scoped = await admin.auth.admin.updateUserById(id, { role: "beachhero_media_reader" });
  assert.ifError(scoped.error);
  assert.equal(scoped.data.user?.role, "beachhero_media_reader");
  writeFileSync(output, `export SUPABASE_MEDIA_READER_EMAIL=${email}\nexport SUPABASE_MEDIA_READER_PASSWORD=${password}\n`, {
    flag: "wx",
    mode: 0o600,
  });
} catch (error) {
  await admin.auth.admin.deleteUser(id);
  throw error;
}
