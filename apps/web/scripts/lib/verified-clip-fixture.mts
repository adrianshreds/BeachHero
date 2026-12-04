import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { measureClip } from "../../src/lib/media/clip-duration.ts";
import { readClipRevision } from "../../src/lib/media/clip-storage-revision.ts";
import { loopbackOrigin } from "./integration-url-policy.mts";
import type { createFixtureSql } from "./lifecycle-fixture-sql.mts";

export async function verifyClipFixture(
  sql: ReturnType<typeof createFixtureSql>, publisher: SupabaseClient, owner: string, media: string,
) {
  const result = sql(`
    select row_to_json(object) from beachhero_private.clip_object_for_verification(:'owner', :'media') as object;
  `, { owner, media });
  assert.ok(result, "Expected a stored synthetic clip");
  const object = JSON.parse(result);
  const { data: { session }, error } = await publisher.auth.getSession();
  assert.ifError(error);
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  assert.ok(session && key);
  const origin = loopbackOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", "NEXT_PUBLIC_SUPABASE_URL");
  const bytes = await readClipRevision(origin, key, session.access_token, object, AbortSignal.timeout(10_000));
  assert.ok(bytes, "Synthetic fixture must read its exact Storage revision");
  const measured = await measureClip(bytes, object.content_type);
  assert.ok(measured.ok, "Synthetic clip must pass the real duration measurement");
  assert.equal(sql(`
    select beachhero_private.record_clip_verification(:'owner', :'media', :'object', :'version', :'size', :'duration', :'etag');
  `, { owner, media, object: object.object_id, version: object.object_version,
    size: String(object.object_size), duration: String(measured.nanoseconds), etag: object.object_etag }), "t");
}
