// Synthetic-media helpers for the app-level suites, on the real store, registry and worker.
import assert from "node:assert/strict";
import { putAndRegister } from "../../src/lib/db/objects.ts";
import { measureClip } from "../../src/lib/media/clip-duration.ts";
import { prepareStoredMedia } from "../../src/lib/media/publication-worker.ts";
import type { Stack } from "./stack.mts";

type Publisher = { rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string } | null }> };
type StoredClip = { object_id: string; object_version: string; object_size: number; storage_path: string; content_type: string; object_etag: string };

export function createFixtures(stack: Stack) {
  return {
    /** Stores an original the way the upload route does, as the owner and scoped to exactly this path. */
    async fixtureUpload(owner: string, path: string, bytes: Buffer, contentType: string) {
      const stored = await putAndRegister({
        store: stack.store, db: stack.db.account(owner, { upload_path: path }), kind: "original", path, owner, contentType,
        body: new Blob([new Uint8Array(bytes)]).stream(), maxBytes: 150_000_000, expectedSize: bytes.length,
      });
      return { data: stored.ok ? { id: stored.id } : null, error: stored.ok ? null : (stored.error ?? new Error(stored.reason)) };
    },

    /** Publishes an uploaded original through the real worker. Null when it was already published. */
    async publishRenditionFixture(publisher: Publisher, owner: string, media: string) {
      const request = await publisher.rpc("publish_media", { p_media_id: media });
      if (request.data === "already_published") return null;
      if (request.error?.code !== "BH001") throw new Error(`Fixture publication was refused (${request.error?.code ?? "no result"})`);
      // One preparation runs at a time project-wide; a concurrent one answers "temporary" and is retried.
      let result = "temporary";
      for (let attempt = 0; attempt < 100 && result === "temporary"; attempt++) {
        result = await prepareStoredMedia(stack.operatorAuthPool, owner, media, false, {
          store: stack.store, scoped: (account, scope) => stack.db.account(account, scope),
        });
        if (result === "temporary") await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(result, "published", `the worker answered ${result}`);
      const { rows: [copy] } = await stack.operator.query<{ storage_path: string; content_type: string; object_id: string; byte_size: string }>(
        "select storage_path, content_type, object_id::text as object_id, byte_size::text as byte_size from beachhero_private.media_renditions where media_id = $1", [media]);
      const bytes = await stack.store.readAll("rendition", copy.object_id, { size: Number(copy.byte_size) }, AbortSignal.timeout(10_000));
      assert.ok(bytes, "the public copy must be readable");
      return { path: copy.storage_path, contentType: copy.content_type, bytes };
    },

    /** Records the measured duration of an uploaded clip, as the verification worker does. */
    async verifyClipFixture(_sql: unknown, _publisher: unknown, owner: string, media: string) {
      const { rows: [object] } = await stack.operator.query<{ o: StoredClip }>(
        "select row_to_json(o) as o from beachhero_private.clip_object_for_verification($1, $2) o", [owner, media]);
      assert.ok(object, "Expected a stored synthetic clip");
      const clip = object.o;
      const bytes = await stack.store.readAll("original", clip.object_id,
        { size: clip.object_size, etag: clip.object_etag }, AbortSignal.timeout(10_000));
      assert.ok(bytes, "Synthetic fixture must read its stored file");
      const measured = await measureClip(bytes, clip.content_type);
      assert.ok(measured.ok, "Synthetic clip must pass the real duration measurement");
      const { rows: [{ ok }] } = await stack.operator.query<{ ok: boolean }>(
        "select beachhero_private.record_clip_verification($1, $2, $3, $4, $5, $6, $7) as ok",
        [owner, media, clip.object_id, clip.object_version, clip.object_size, measured.nanoseconds, clip.object_etag]);
      assert.equal(ok, true);
    },
  };
}
