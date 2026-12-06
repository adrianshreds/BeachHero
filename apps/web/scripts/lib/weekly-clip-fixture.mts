import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { storagePathFor } from "../../src/lib/media/rules.ts";
import { deleteAccountAndMedia } from "./account-cleanup.mts";
import { signInFixtureByEmail } from "./email-auth.mts";
import { fixtureDatabaseUrl, loopbackOrigin, pinnedFetch } from "./integration-url-policy.mts";
import { createFixtureSql } from "./lifecycle-fixture-sql.mts";
import { fixtureUpload, publishRenditionFixture } from "./published-rendition-fixture.mts";

export async function weeklyClipFixtures() {
  const url = loopbackOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", "NEXT_PUBLIC_SUPABASE_URL");
  const database = fixtureDatabaseUrl(process.env.SUPABASE_DB_URL ?? "");
  assert.notEqual(database.port, "54322", "Use a disposable preview database");
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.ok(key && service);
  const options = { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: pinnedFetch(url) } };
  const admin = createClient(url, service, options);
  const owner = createClient(url, key, options);
  const email = `hero9-weekly-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  assert.ifError(error);
  assert.ok(data.user);
  const accountId = data.user.id;
  await signInFixtureByEmail(admin, owner, email);
  const sql = createFixtureSql(database.href);
  const bytes = readFileSync(new URL("../fixtures/synthetic-clip.mp4", import.meta.url));

  const renditionPaths = new Map<string, string>();

  return {
    async publish(beach: string, caption: string, hoursAgo: number) {
      const id = randomUUID();
      const path = storagePathFor(accountId, id, "mp4");
      assert.ifError((await owner.from("media").insert({ id, beach_id: beach, captured_on: "2025-12-04",
        kind: "clip", content_type: "video/mp4", storage_path: path, caption })).error);
      assert.ifError((await fixtureUpload(accountId, path, bytes, "video/mp4")).error);
      const rendition = await publishRenditionFixture(owner, accountId, id);
      assert.ok(rendition);
      renditionPaths.set(id, rendition.path);
      const reaction = await owner.rpc("set_capture_shaka", { p_media_id: id, p_active: true });
      assert.ifError(reaction.error);
      sql("update beachhero_private.shaka_reactions set reacted_at = clock_timestamp() - make_interval(hours => :'hours'::integer) where media_id = :'id' and account_id = :'user';",
        { id, hours: String(hoursAgo), user: accountId });
      return id;
    },
    renditionPath(id: string) {
      const path = renditionPaths.get(id);
      assert.ok(path, "Expected a published rendition for the synthetic clip");
      return path;
    },
    async beginDeletion(id: string) {
      assert.ifError((await owner.rpc("begin_media_deletion", { p_media_id: id })).error);
    },
    async cleanup() { await deleteAccountAndMedia(admin, accountId); },
  };
}
