/**
 * HERO-80 offline: the Studio finalize/publish actions record a server-side
 * duration measurement bound to the exact stored object version (service-role
 * RPCs) before calling the ready/publication RPCs. Fake clients, no network.
 * The database half is supabase/tests/video_duration_verification.sql and the
 * live stack half is scripts/video-duration.integration.mts.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadStudioActions } from "./lib/load-studio-actions.ts";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`./fixtures/video-duration/${name}`, import.meta.url)));

const OWNER = "11111111-1111-4111-8111-111111111111";
const MEDIA = "22222222-2222-4222-8222-222222222222";

type Call = { name: string; args: Record<string, unknown> };

function userClient(opts: {
  contentType: string;
  mediaType: string;
  status?: string;
  stored?: Uint8Array;
  rpcError?: string;
}) {
  const calls = { rpc: [] as string[], downloads: 0, downloaded: [] as string[] };
  const row = {
    id: MEDIA,
    photographer_id: OWNER,
    storage_bucket: "media-private",
    storage_path: `${OWNER}/2026/${MEDIA}.mp4`,
    status: opts.status ?? "uploading",
    declared_byte_size: opts.stored?.length ?? 10,
    content_type: opts.contentType,
    media_type: opts.mediaType,
  };
  const query = {
    select() { return query; },
    eq() { return query; },
    async maybeSingle() { return { data: row, error: null }; },
  };
  const client = {
    from() { return query; },
    storage: {
      from(bucket: string) {
        return {
          async download(path: string) {
            calls.downloads += 1;
            calls.downloaded.push(`${bucket}/${path}`);
            return opts.stored ? { data: new Blob([opts.stored]), error: null } : { data: null, error: { message: "missing" } };
          },
        };
      },
    },
    async rpc(name: string) {
      if (name === "public_media_eligible") return { data: false, error: null };
      calls.rpc.push(name);
      if (opts.rpcError) return { data: null, error: { message: opts.rpcError } };
      return name === "publish_owned_media" ? { data: MEDIA, error: null } : { data: { ...row, status: "ready" }, error: null };
    },
  };
  return { client, calls };
}

const ROW_PATH = `${OWNER}/2026/${MEDIA}.mp4`;

function adminClient(opts: {
  versions?: (string | null)[];
  names?: string[];
  identityError?: { code?: string; message?: string };
  recordError?: string;
} = {}) {
  const calls: Call[] = [];
  const versions = [...(opts.versions ?? ["v-1", "v-1"])];
  const names = [...(opts.names ?? [ROW_PATH, ROW_PATH])];
  return {
    calls,
    names: () => calls.map((c) => c.name),
    async rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      if (name === "trusted_media_object_identity") {
        if (opts.identityError) return { data: null, error: opts.identityError };
        const version = versions.length > 1 ? versions.shift()! : versions[0];
        const name = names.length > 1 ? names.shift()! : names[0];
        return {
          data: { object_id: "obj-1", object_version: version, object_size: 1, bucket_id: "media-private", name },
          error: null,
        };
      }
      if (name === "record_video_duration_verification") {
        return opts.recordError ? { data: null, error: { message: opts.recordError } } : { data: null, error: null };
      }
      throw new Error(`unexpected admin rpc ${name}`);
    },
  };
}

test("finalize: a 20 s video is recorded for the exact object version, then the ready RPC runs", async () => {
  const u = userClient({ contentType: "video/mp4", mediaType: "video", stored: fixture("synthetic-20s.mp4") });
  const a = adminClient();
  const result = await (await loadStudioActions(u.client, OWNER, a)).finalizeMediaUploadAction({ mediaId: MEDIA });
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(a.names(), ["trusted_media_object_identity", "trusted_media_object_identity", "record_video_duration_verification"]);
  assert.deepEqual({ ...a.calls[2].args }, {
    p_media_id: MEDIA,
    p_object_id: "obj-1",
    p_object_version: "v-1",
    p_duration_units: 20000,
    p_duration_timescale: 1000,
  });
  assert.deepEqual(u.calls.rpc, ["finalize_media_upload"]);
});

test("finalize: a null object version (pre-versioning object) is passed through unchanged", async () => {
  const u = userClient({ contentType: "video/mp4", mediaType: "video", stored: fixture("synthetic-20s.mp4") });
  const a = adminClient({ versions: [null, null] });
  assert.equal((await (await loadStudioActions(u.client, OWNER, a)).finalizeMediaUploadAction({ mediaId: MEDIA })).ok, true);
  assert.equal(a.calls[2].args.p_object_version, null);
});

test("finalize: an object replaced during the check is not recorded or finalized and is retry-safe", async () => {
  const u = userClient({ contentType: "video/mp4", mediaType: "video", stored: fixture("synthetic-20s.mp4") });
  const a = adminClient({ versions: ["v-1", "v-2"] });
  const result = await (await loadStudioActions(u.client, OWNER, a)).finalizeMediaUploadAction({ mediaId: MEDIA });
  assert.equal(result.ok, false);
  assert.equal(result.rejection, undefined);
  assert.match(result.message ?? "", /changed while BeachHero was checking/);
  assert.deepEqual(a.names(), ["trusted_media_object_identity", "trusted_media_object_identity"]);
  assert.deepEqual(u.calls.rpc, []);
});

test("finalize: bytes are downloaded from the location the identity names, not the path read earlier", async () => {
  const u = userClient({ contentType: "video/mp4", mediaType: "video", stored: fixture("synthetic-20s.mp4") });
  const moved = `${OWNER}/2026/moved.mp4`;
  const a = adminClient({ names: [moved, moved] });
  assert.equal((await (await loadStudioActions(u.client, OWNER, a)).finalizeMediaUploadAction({ mediaId: MEDIA })).ok, true);
  assert.deepEqual(u.calls.downloaded, [`media-private/${moved}`]);
});

test("finalize: a location change between the identity reads is not recorded or finalized", async () => {
  const u = userClient({ contentType: "video/mp4", mediaType: "video", stored: fixture("synthetic-20s.mp4") });
  const a = adminClient({ names: [ROW_PATH, `${OWNER}/2026/other.mp4`] });
  const result = await (await loadStudioActions(u.client, OWNER, a)).finalizeMediaUploadAction({ mediaId: MEDIA });
  assert.equal(result.ok, false);
  assert.equal(result.rejection, undefined);
  assert.match(result.message ?? "", /changed while BeachHero was checking/);
  assert.deepEqual(a.names(), ["trusted_media_object_identity", "trusted_media_object_identity"]);
  assert.deepEqual(u.calls.rpc, []);
});

test("finalize: an identity without a location fails closed", async () => {
  const u = userClient({ contentType: "video/mp4", mediaType: "video", stored: fixture("synthetic-20s.mp4") });
  const a = {
    calls: [] as Call[],
    async rpc(name: string, args: Record<string, unknown>) {
      this.calls.push({ name, args });
      return { data: { object_id: "obj-1", object_version: "v-1", object_size: 1 }, error: null };
    },
  };
  const result = await (await loadStudioActions(u.client, OWNER, a)).finalizeMediaUploadAction({ mediaId: MEDIA });
  assert.equal(result.ok, false);
  assert.equal(u.calls.downloads, 0);
  assert.deepEqual(u.calls.rpc, []);
});

test("finalize: a refused record (object changed under the lock) stops before the ready RPC", async () => {
  const u = userClient({ contentType: "video/mp4", mediaType: "video", stored: fixture("synthetic-20s.mp4") });
  const a = adminClient({ recordError: "stored object changed since it was measured" });
  const result = await (await loadStudioActions(u.client, OWNER, a)).finalizeMediaUploadAction({ mediaId: MEDIA });
  assert.equal(result.ok, false);
  assert.equal(result.rejection, undefined);
  assert.deepEqual(u.calls.rpc, []);
});

for (const name of ["synthetic-21s.mp4", "synthetic-20s-mvhd-plus-1-tick.mp4"]) {
  test(`finalize: ${name} is refused and nothing is recorded`, async () => {
    const u = userClient({ contentType: "video/mp4", mediaType: "video", stored: fixture(name) });
    const a = adminClient();
    const result = await (await loadStudioActions(u.client, OWNER, a)).finalizeMediaUploadAction({ mediaId: MEDIA });
    assert.equal(result.rejection, "video_duration");
    assert.deepEqual(a.names(), ["trusted_media_object_identity"]);
    assert.deepEqual(u.calls.rpc, []);
  });
}

test("finalize: the database's missing/stale refusal is reported as retry-safe, not as too long", async () => {
  const u = userClient({
    contentType: "video/mp4",
    mediaType: "video",
    stored: fixture("synthetic-20s.mp4"),
    rpcError: "trusted server-measured video duration is missing or stale",
  });
  const result = await (await loadStudioActions(u.client, OWNER, adminClient())).finalizeMediaUploadAction({ mediaId: MEDIA });
  assert.equal(result.ok, false);
  assert.equal(result.rejection, undefined);
  assert.match(result.message ?? "", /exact file/);
});

test("finalize: no service-role client configured fails closed before any read or RPC", async () => {
  const u = userClient({ contentType: "video/mp4", mediaType: "video", stored: fixture("synthetic-20s.mp4") });
  const result = await (await loadStudioActions(u.client, OWNER, null)).finalizeMediaUploadAction({ mediaId: MEDIA });
  assert.equal(result.ok, false);
  assert.equal(result.rejection, undefined);
  assert.equal(u.calls.downloads, 0);
  assert.deepEqual(u.calls.rpc, []);
});

test("finalize: an identity lookup error fails closed", async () => {
  const u = userClient({ contentType: "video/mp4", mediaType: "video", stored: fixture("synthetic-20s.mp4") });
  const a = adminClient({ identityError: { code: "PGRST301", message: "jwt" } });
  const result = await (await loadStudioActions(u.client, OWNER, a)).finalizeMediaUploadAction({ mediaId: MEDIA });
  assert.equal(result.ok, false);
  assert.deepEqual(u.calls.rpc, []);
});

test("rollout: before the HERO-80 migration (function missing) the HERO-43 app-path check still applies", async () => {
  const missing = { code: "PGRST202", message: "Could not find the function" };
  const ok = userClient({ contentType: "video/mp4", mediaType: "video", stored: fixture("synthetic-20s.mp4") });
  const a = adminClient({ identityError: missing });
  assert.equal((await (await loadStudioActions(ok.client, OWNER, a)).finalizeMediaUploadAction({ mediaId: MEDIA })).ok, true);
  assert.deepEqual(a.names(), ["trusted_media_object_identity"], "no record call without the function");
  assert.deepEqual(ok.calls.rpc, ["finalize_media_upload"]);
  const long = userClient({ contentType: "video/mp4", mediaType: "video", stored: fixture("synthetic-21s.mp4") });
  const r = await (await loadStudioActions(long.client, OWNER, adminClient({ identityError: missing }))).finalizeMediaUploadAction({ mediaId: MEDIA });
  assert.equal(r.rejection, "video_duration");
  assert.deepEqual(long.calls.rpc, []);
});

test("publish: a ready 20 s video is re-measured and recorded before the publication RPC", async () => {
  const u = userClient({ contentType: "video/mp4", mediaType: "video", status: "ready", stored: fixture("synthetic-20s.mp4") });
  const a = adminClient();
  const result = await (await loadStudioActions(u.client, OWNER, a)).requestMediaPublicationAction(MEDIA);
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(a.names(), ["trusted_media_object_identity", "trusted_media_object_identity", "record_video_duration_verification"]);
  assert.deepEqual(u.calls.rpc, ["publish_owned_media"]);
});

test("publish: a stale binding refusal from the database is retry-safe and not 'Not published'", async () => {
  const u = userClient({
    contentType: "video/mp4",
    mediaType: "video",
    status: "ready",
    stored: fixture("synthetic-20s.mp4"),
    rpcError: "trusted server-measured video duration is missing or stale",
  });
  const result = await (await loadStudioActions(u.client, OWNER, adminClient())).requestMediaPublicationAction(MEDIA);
  assert.equal(result.ok, false);
  assert.equal(result.rejection, undefined);
});

test("photos never touch the service-role duration record", async () => {
  const a = adminClient();
  const f = userClient({ contentType: "image/jpeg", mediaType: "photo" });
  const studio = await loadStudioActions(f.client, OWNER, a);
  assert.equal((await studio.finalizeMediaUploadAction({ mediaId: MEDIA })).ok, true);
  const p = userClient({ contentType: "image/png", mediaType: "photo", status: "ready" });
  assert.equal((await (await loadStudioActions(p.client, OWNER, a)).requestMediaPublicationAction(MEDIA)).ok, true);
  assert.deepEqual(a.calls, []);
});
