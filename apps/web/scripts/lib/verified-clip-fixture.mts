import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { measureClip } from "../../src/lib/media/clip-duration.ts";
import type { createFixtureSql } from "./lifecycle-fixture-sql.mts";

export async function verifyClipFixture(
  sql: ReturnType<typeof createFixtureSql>, publisher: SupabaseClient, owner: string, media: string,
) {
  const result = sql(`
    select row_to_json(object) from beachhero_private.clip_object_for_verification(:'owner', :'media') as object;
  `, { owner, media });
  assert.ok(result, "Expected a stored synthetic clip");
  const object = JSON.parse(result);
  const { data, error } = await publisher.storage.from("media").download(object.storage_path);
  assert.ifError(error);
  const bytes = Buffer.from(await data.arrayBuffer());
  assert.equal(bytes.length, object.object_size);
  const measured = await measureClip(bytes, object.content_type);
  assert.ok(measured.ok, "Synthetic clip must pass the real duration measurement");
  assert.equal(sql(`
    select beachhero_private.record_clip_verification(:'owner', :'media', :'object', :'version', :'size', :'duration');
  `, { owner, media, object: object.object_id, version: object.object_version,
    size: String(object.object_size), duration: String(measured.nanoseconds) }), "t");
}
