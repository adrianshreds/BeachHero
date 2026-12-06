// Disposable-only fixture client. It exercises the same scoped Storage claims
// as the web server, with the disposable project's local signing key.
import assert from "node:assert/strict";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SignJWT } from "jose";
import { makePublicRendition } from "../../src/lib/media/public-rendition.ts";
import { readClipRevision, type StoredClip } from "../../src/lib/media/clip-storage-revision.ts";
import { fixtureDatabaseUrl, loopbackOrigin, pinnedFetch } from "./integration-url-policy.mts";
import { createFixtureSql } from "./lifecycle-fixture-sql.mts";

function preview() {
  const origin = loopbackOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", "NEXT_PUBLIC_SUPABASE_URL");
  const db = fixtureDatabaseUrl(process.env.SUPABASE_DB_URL ?? "");
  assert.notEqual(new URL(origin).port, "54321");
  assert.notEqual(db.port, "54322");
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const signingKey = process.env.BEACHHERO_FIXTURE_JWT_SECRET;
  assert.ok(key && signingKey, "Run with the disposable preview test launcher");
  return { origin, key, signingKey, sql: createFixtureSql(db.href) };
}

async function scopedStorage(owner: string, claims: Record<string, string>) {
  const { origin, key, signingKey } = preview();
  const token = await new SignJWT({ sub: owner, role: "authenticated", ...claims })
    .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1m")
    .sign(new TextEncoder().encode(signingKey));
  return createClient(origin, key, {
    accessToken: async () => token,
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: pinnedFetch(origin) },
  }).storage.from("media");
}

export async function fixtureUpload(owner: string, path: string, bytes: Buffer, contentType: string) {
  return (await scopedStorage(owner, { upload_path: path })).upload(path, bytes, { contentType, upsert: false });
}

export async function publishRenditionFixture(publisher: SupabaseClient, owner: string, media: string) {
  const { origin, key, sql } = preview();
  const request = await publisher.rpc("publish_media", { p_media_id: media });
  if (request.data === "already_published") return null;
  if (request.error?.code !== "BH001") throw new Error(`Fixture publication was refused (${request.error?.code ?? "no result"})`);
  const result = sql(
    "select row_to_json(s) from beachhero_private.publication_source(:'owner', :'media') s;", { owner, media },
  );
  assert.ok(result, "Expected an uploaded synthetic original");
  const source = JSON.parse(result) as StoredClip;
  const { data: { session }, error } = await publisher.auth.getSession();
  assert.ifError(error);
  assert.ok(session);
  const bytes = await readClipRevision(origin, key, session.access_token, source, AbortSignal.timeout(10_000));
  assert.ok(bytes);
  const rendition = await makePublicRendition(bytes, source.content_type);
  assert.ok(rendition.ok, rendition.ok ? undefined : rendition.reason);
  const destination = JSON.parse(sql(
    "select row_to_json(r) from beachhero_private.reserve_media_rendition(:'owner', :'media') r;", { owner, media },
  )) as { storage_path: string; content_type: string };
  const writer = await scopedStorage(owner, { rendition_path: destination.storage_path });
  const upload = await writer.upload(destination.storage_path, rendition.bytes, { contentType: destination.content_type });
  assert.ifError(upload.error);
  assert.ok(upload.data);
  assert.equal(sql(`select beachhero_private.finish_media_publication(:'owner', :'media', :'original', :'revision',
    :'etag', :'size', :'output', :'outsize', nullif(:'duration', '')::bigint);`, {
    owner, media, original: source.object_id, revision: source.object_version, etag: source.object_etag,
    size: String(source.object_size), output: upload.data.id, outsize: String(rendition.bytes.length),
    duration: rendition.durationNs === null ? "" : String(rendition.durationNs),
  }), "published");
  return { path: destination.storage_path, contentType: destination.content_type, bytes: rendition.bytes };
}
