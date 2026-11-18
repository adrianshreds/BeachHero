/**
 * HERO-43 offline: the real Studio finalize/publish server actions read the
 * stored bytes back and refuse >20 s or unverifiable videos BEFORE calling the
 * ready/publication RPCs. Fake Supabase client (no network); the live stack
 * version is scripts/video-duration.integration.mts.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadStudioActions as loadWithAdmin, stableTrustedAdmin } from "./lib/load-studio-actions.ts";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`./fixtures/video-duration/${name}`, import.meta.url)));

const OWNER = "11111111-1111-4111-8111-111111111111";
const MEDIA = "22222222-2222-4222-8222-222222222222";

// HERO-80: the action downloads from the location the trusted identity names,
// so the default fake service-role client names this fixture's stored object.
const loadStudioActions = (
  client: unknown,
  userId: string,
  admin: unknown = stableTrustedAdmin([], { bucket_id: "media-private", name: `${OWNER}/2026/${MEDIA}.mp4` }),
) => loadWithAdmin(client, userId, admin);

function fakeClient(opts: {
  contentType: string;
  mediaType: string;
  status?: string;
  stored?: Uint8Array | "error" | "throw";
  declared?: number;
  /** What the public eligibility lookup answers: true, false (default) or an error. */
  alreadyPublic?: boolean | "error";
  /** HERO-80: the finalize/publish RPC raises the stale-binding refusal. */
  staleBinding?: boolean;
}) {
  const calls = { rpc: [] as string[], downloads: [] as string[], eligibility: 0 };
  const stored = opts.stored;
  const row = {
    id: MEDIA,
    photographer_id: OWNER,
    storage_bucket: "media-private",
    storage_path: `${OWNER}/2026/${MEDIA}.mp4`,
    status: opts.status ?? "uploading",
    declared_byte_size: opts.declared ?? (stored instanceof Uint8Array ? stored.length : 10),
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
            calls.downloads.push(`${bucket}/${path}`);
            if (stored === "throw") throw new Error("network");
            if (stored === "error" || !stored) return { data: null, error: { message: "Object not found" } };
            return { data: new Blob([stored]), error: null };
          },
        };
      },
    },
    async rpc(name: string) {
      if (name === "public_media_eligible") {
        calls.eligibility += 1;
        return opts.alreadyPublic === "error"
          ? { data: null, error: { message: "lookup failed" } }
          : { data: opts.alreadyPublic === true, error: null };
      }
      calls.rpc.push(name);
      if (opts.staleBinding) {
        return { data: null, error: { message: "trusted server-measured video duration is missing or stale for this media" } };
      }
      return name === "publish_owned_media" ? { data: MEDIA, error: null } : { data: { ...row, status: "ready" }, error: null };
    },
  };
  return { client, calls };
}

test("finalize: exactly 20 s video is read back from Storage, then the ready RPC runs", async () => {
  const f = fakeClient({ contentType: "video/mp4", mediaType: "video", stored: fixture("synthetic-20s.mp4") });
  const studio = await loadStudioActions(f.client, OWNER);
  const result = await studio.finalizeMediaUploadAction({ mediaId: MEDIA });
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(f.calls.downloads, [`media-private/${OWNER}/2026/${MEDIA}.mp4`]);
  assert.deepEqual(f.calls.rpc, ["finalize_media_upload"]);
});

for (const name of ["synthetic-21s.mp4", "synthetic-20_04s.mp4", "synthetic-10s-fragmented.mp4"]) {
  test(`finalize: ${name} is refused with a typed rejection and the ready RPC never runs`, async () => {
    const f = fakeClient({ contentType: "video/mp4", mediaType: "video", stored: fixture(name) });
    const studio = await loadStudioActions(f.client, OWNER);
    const result = await studio.finalizeMediaUploadAction({ mediaId: MEDIA });
    assert.equal(result.ok, false);
    assert.equal(result.rejection, "video_duration");
    assert.deepEqual(f.calls.rpc, []);
  });
}

test("finalize: QuickTime content type is checked the same way", async () => {
  const f = fakeClient({ contentType: "video/quicktime", mediaType: "video", stored: fixture("synthetic-21s.mp4") });
  const studio = await loadStudioActions(f.client, OWNER);
  assert.equal((await studio.finalizeMediaUploadAction({ mediaId: MEDIA })).rejection, "video_duration");
  assert.deepEqual(f.calls.rpc, []);
});

test("finalize: an unreadable stored object fails closed without a definite rejection (retry-safe)", async () => {
  for (const stored of ["error", "throw"] as const) {
    const f = fakeClient({ contentType: "video/mp4", mediaType: "video", stored });
    const studio = await loadStudioActions(f.client, OWNER);
    const result = await studio.finalizeMediaUploadAction({ mediaId: MEDIA });
    assert.equal(result.ok, false);
    assert.equal(result.rejection, undefined);
    assert.deepEqual(f.calls.rpc, []);
  }
});

test("finalize: stored bytes that differ from the declared size are refused", async () => {
  const bytes = fixture("synthetic-20s.mp4");
  const f = fakeClient({ contentType: "video/mp4", mediaType: "video", stored: bytes, declared: bytes.length + 1 });
  const studio = await loadStudioActions(f.client, OWNER);
  assert.equal((await studio.finalizeMediaUploadAction({ mediaId: MEDIA })).rejection, "video_duration");
  assert.deepEqual(f.calls.rpc, []);
});

test("finalize: photos are unchanged (no Storage read-back, RPC runs)", async () => {
  const f = fakeClient({ contentType: "image/jpeg", mediaType: "photo" });
  const studio = await loadStudioActions(f.client, OWNER);
  assert.equal((await studio.finalizeMediaUploadAction({ mediaId: MEDIA })).ok, true);
  assert.deepEqual(f.calls.downloads, []);
  assert.deepEqual(f.calls.rpc, ["finalize_media_upload"]);
});

test("publish: a ready 21 s video (finalized before this check) is refused before the publication RPC", async () => {
  const f = fakeClient({ contentType: "video/mp4", mediaType: "video", status: "ready", stored: fixture("synthetic-21s.mp4") });
  const studio = await loadStudioActions(f.client, OWNER);
  const result = await studio.requestMediaPublicationAction(MEDIA);
  assert.equal(result.ok, false);
  assert.equal(result.rejection, "video_duration");
  assert.deepEqual(f.calls.rpc, []);
  // The video is already ready: the copy says it stays private and was not
  // made public, never that it was "not made ready".
  assert.match(result.message ?? "", /stays private/);
  assert.match(result.message ?? "", /longer than 20 seconds/);
  assert.doesNotMatch(result.message ?? "", /not made ready/);
});

test("publish: a 20 s video and a photo still publish", async () => {
  const v = fakeClient({ contentType: "video/mp4", mediaType: "video", status: "ready", stored: fixture("synthetic-20s.mp4") });
  const fresh = await (await loadStudioActions(v.client, OWNER)).requestMediaPublicationAction(MEDIA);
  assert.equal(fresh.ok, true);
  assert.equal(fresh.alreadyPublic, undefined, "a new publication is not reported as an earlier one");
  assert.deepEqual(v.calls.rpc, ["publish_owned_media"]);
  const p = fakeClient({ contentType: "image/png", mediaType: "photo", status: "ready" });
  assert.equal((await (await loadStudioActions(p.client, OWNER)).requestMediaPublicationAction(MEDIA)).ok, true);
  assert.deepEqual(p.calls.downloads, []);
});

test("publish: an unreadable video is not published and not reported as a definite refusal", async () => {
  const f = fakeClient({ contentType: "video/mp4", mediaType: "video", status: "ready", stored: "error" });
  const studio = await loadStudioActions(f.client, OWNER);
  const result = await studio.requestMediaPublicationAction(MEDIA);
  assert.equal(result.ok, false);
  assert.equal(result.rejection, undefined);
  assert.deepEqual(f.calls.rpc, []);
});

test("publish: a retry on a video that is already public reports it as published and changes nothing", async () => {
  const f = fakeClient({ contentType: "video/mp4", mediaType: "video", status: "ready", stored: fixture("synthetic-21s.mp4"), alreadyPublic: true });
  const result = await (await loadStudioActions(f.client, OWNER)).requestMediaPublicationAction(MEDIA);
  assert.equal(result.ok, true, result.message);
  assert.equal(result.rejection, undefined);
  assert.match(result.message ?? "", /Already published/);
  assert.equal(result.alreadyPublic, true, "typed so the forms can confirm the existing publication");
  assert.deepEqual(f.calls.downloads, []);
  assert.deepEqual(f.calls.rpc, [], "no publication call is made for an already-public video");
});

test("publish: a failed public lookup is an unknown outcome, never a definite refusal, and changes nothing", async () => {
  for (const stored of [fixture("synthetic-21s.mp4"), fixture("synthetic-20s.mp4")]) {
    const f = fakeClient({ contentType: "video/mp4", mediaType: "video", status: "ready", stored, alreadyPublic: "error" });
    const result = await (await loadStudioActions(f.client, OWNER)).requestMediaPublicationAction(MEDIA);
    assert.equal(result.ok, false);
    assert.equal(result.rejection, undefined, "the client must not say 'Not published' when visibility is unknown");
    assert.equal(f.calls.eligibility, 1);
    assert.deepEqual(f.calls.downloads, []);
    assert.deepEqual(f.calls.rpc, []);
  }
});

test("publish: photos skip the public lookup and the duration check entirely", async () => {
  const p = fakeClient({ contentType: "image/jpeg", mediaType: "photo", status: "ready", alreadyPublic: true });
  assert.equal((await (await loadStudioActions(p.client, OWNER)).requestMediaPublicationAction(MEDIA)).ok, true);
  assert.equal(p.calls.eligibility, 0);
  assert.deepEqual(p.calls.rpc, ["publish_owned_media"]);
});

test("finalize and publish: a video content type is checked even if the row's media type disagrees", async () => {
  const f = fakeClient({ contentType: "video/mp4", mediaType: "photo", stored: fixture("synthetic-21s.mp4") });
  const studio = await loadStudioActions(f.client, OWNER);
  assert.equal((await studio.finalizeMediaUploadAction({ mediaId: MEDIA })).rejection, "video_duration");
  const p = fakeClient({ contentType: "video/quicktime", mediaType: "photo", status: "ready", stored: fixture("synthetic-21s.mp4") });
  assert.equal((await (await loadStudioActions(p.client, OWNER)).requestMediaPublicationAction(MEDIA)).rejection, "video_duration");
  assert.deepEqual([...f.calls.rpc, ...p.calls.rpc], []);
});

// ---------- HERO-80: a stopped duration check is typed so both forms report it as definite ----------
test("HERO-80 finalize: a stopped duration check is typed, keeps the id and never calls the ready RPC", async () => {
  for (const [label, stored, admin] of [
    ["unreadable object", "error", undefined],
    ["no service-role client", fixture("synthetic-20s.mp4"), null],
  ] as const) {
    const f = fakeClient({ contentType: "video/mp4", mediaType: "video", stored });
    const studio = admin === null ? await loadStudioActions(f.client, OWNER, null) : await loadStudioActions(f.client, OWNER);
    const result = await studio.finalizeMediaUploadAction({ mediaId: MEDIA });
    assert.equal(result.ok, false, label);
    assert.equal(result.stopped, "duration_verification", label);
    assert.equal(result.rejection, undefined, label);
    assert.equal(result.mediaId, MEDIA, label);
    assert.match(result.message ?? "", /nothing changed/, label);
    assert.deepEqual(f.calls.rpc, [], label);
  }
});

test("HERO-80 finalize and publish: a stale-binding refusal from the database is typed as stopped", async () => {
  const fin = fakeClient({ contentType: "video/mp4", mediaType: "video", stored: fixture("synthetic-20s.mp4"), staleBinding: true });
  const f = await (await loadStudioActions(fin.client, OWNER)).finalizeMediaUploadAction({ mediaId: MEDIA });
  assert.equal(f.stopped, "duration_verification"); assert.equal(f.mediaId, MEDIA); assert.equal(f.rejection, undefined);
  assert.deepEqual(fin.calls.rpc, ["finalize_media_upload"]);
  const pub = fakeClient({ contentType: "video/mp4", mediaType: "video", status: "ready", stored: fixture("synthetic-20s.mp4"), staleBinding: true });
  const p = await (await loadStudioActions(pub.client, OWNER)).requestMediaPublicationAction(MEDIA);
  assert.equal(p.stopped, "duration_verification"); assert.equal(p.mediaId, MEDIA); assert.equal(p.rejection, undefined);
  assert.equal(pub.calls.eligibility, 1, "the not-public lookup ran first");
});

test("HERO-80 publish: an unreadable video is typed as stopped only after the not-public lookup", async () => {
  const f = fakeClient({ contentType: "video/mp4", mediaType: "video", status: "ready", stored: "error" });
  const result = await (await loadStudioActions(f.client, OWNER)).requestMediaPublicationAction(MEDIA);
  assert.equal(result.stopped, "duration_verification"); assert.equal(f.calls.eligibility, 1); assert.deepEqual(f.calls.rpc, []);
  const lookupFailed = fakeClient({ contentType: "video/mp4", mediaType: "video", status: "ready", stored: "error", alreadyPublic: "error" });
  const unknown = await (await loadStudioActions(lookupFailed.client, OWNER)).requestMediaPublicationAction(MEDIA);
  assert.equal(unknown.stopped, undefined, "visibility unknown: never typed as a definite stop");
});

test("HERO-80: ordinary RPC errors stay untyped (unknown to the forms)", async () => {
  const f = fakeClient({ contentType: "image/jpeg", mediaType: "photo", stored: fixture("synthetic-20s.mp4") });
  f.client.rpc = async (name: string) => { f.calls.rpc.push(name); return { data: null, error: { message: "connection reset" } }; };
  const fin = await (await loadStudioActions(f.client, OWNER)).finalizeMediaUploadAction({ mediaId: MEDIA });
  assert.equal(fin.ok, false); assert.equal(fin.stopped, undefined);
  const pub = await (await loadStudioActions(f.client, OWNER)).requestMediaPublicationAction(MEDIA);
  assert.equal(pub.ok, false); assert.equal(pub.stopped, undefined);
});
