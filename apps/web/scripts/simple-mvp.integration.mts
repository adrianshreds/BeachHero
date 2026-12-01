/**
 * TES simple MVP lifecycle on a disposable local Supabase stack (`supabase
 * start` + `db reset`). Synthetic @example.test accounts and synthetic media
 * only. Never point this at a hosted project.
 *
 *   npm run test:simple-mvp
 *
 * TES-1  a signed-in photographer reserves, uploads, finalizes and publishes a
 *        photo with beach + date through the production Studio actions; retries
 *        leave exactly one published item.
 * TES-2  a signed-out visitor finds it by beach + date through the production
 *        gallery library and opens it through the production content route;
 *        empty results and wrong dates/beaches stay empty; a short clip plays
 *        with HTTP Range.
 * TES-3  only the owner can change or remove their media; a signed-in surfer
 *        reports it; resolving a report alone hides nothing; a moderator hides
 *        it through the explicit hide action; hidden media is gone from the app
 *        and closed in Storage; Storage signed URLs shared before the hide stop
 *        serving photo and video bytes (full and Range); an interrupted hide
 *        keeps the private original and a retry finishes securing it; retries
 *        are idempotent; the owner cannot republish that record or re-upload
 *        to its path, but a fresh upload is a separate record. The owner's
 *        deletion of a hidden upload, or of their account, removes the hidden
 *        original from Storage; a Storage failure keeps a record to retry from.
 *        An account deletion that Auth refuses removes no file. Media created and hidden while the account is being deleted is still
 *        removed, and a failed final cleanup is finished by a moderator.
 *
 * Production modules are loaded unmodified (types stripped) with only the
 * Next.js cookie/session wrappers replaced by real Supabase clients: the
 * photographer's signed-in client, a real anonymous client, and the local
 * service-role client where production code uses it server-side.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { before, describe, it } from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { loadAppModule } from "./lib/load-app-module.ts";
import { loadStudioActions, type StudioActions } from "./lib/load-studio-actions.ts";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
if (!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(url)) {
  throw new Error("TES simple MVP lifecycle only runs against a local disposable stack");
}
const anonKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const serviceKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

const noPersist = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, serviceKey, noPersist);
const visitor = createClient(url, anonKey, noPersist);

// Beach + beach-local date nobody else in the CI database uses.
const BEACH = "dominical";
const OTHER_BEACH = "playa-chaman";
const DATE = "2026-11-20";
const WRONG_DATE = "2026-11-21";

// 1x1 baseline JPEG (synthetic, no camera metadata).
const PHOTO = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
  "base64",
);

// Synthetic 20 s H.264 clip shared with the HERO-80 live suite.
const CLIP = readFileSync(new URL("./fixtures/video-duration/synthetic-20s.mp4", import.meta.url));

type GalleryItem = { id: string; beachSlug: string; mediaType: string; captureLocalDate: string; publicUrl: string; photographerDisplayName: string };
type GalleryLib = {
  listPublicGalleryForBeach(slug: string, o?: { captureLocalDate?: string }): Promise<{ ok: boolean; items: GalleryItem[]; message?: string }>;
  getPublicGalleryItem(id: string): Promise<{ ok: true; item: GalleryItem } | { ok: false; message: string }>;
};
type FormState = { ok: boolean; message: string | null };
type ReportActions = { submitMediaReportAction(prev: FormState, fd: FormData): Promise<FormState> };
type ModActions = {
  hideReportedMediaAction(prev: FormState, fd: FormData): Promise<FormState>;
  secureHiddenMediaAction(prev: FormState, fd: FormData): Promise<FormState>;
  triageModerationReportAction(prev: FormState, fd: FormData): Promise<FormState>;
};
type DeletionActions = {
  deleteHiddenUploadAction(prev: FormState, fd: FormData): Promise<FormState>;
  deleteAccountAction(prev: FormState | null, fd: FormData): Promise<FormState & { redirectTo?: string; accountDeleted?: boolean }>;
};
type StorageBucket = ReturnType<SupabaseClient["storage"]["from"]>;
type MoveResult = Awaited<ReturnType<StorageBucket["move"]>>;
type ContentRoute = { GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> };

async function signedInAccount(label: string, roles: string[] = [], displayName?: string) {
  const email = `tes-${label}-${randomUUID()}@example.test`;
  const password = `Synthetic-${randomUUID()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  assert.equal(created.error, null, created.error?.message);
  const userId = created.data.user!.id;
  for (const role of roles) {
    const r = await admin.from("user_roles").insert({ user_id: userId, role });
    assert.equal(r.error, null, r.error?.message);
  }
  if (displayName) {
    const p = await admin.from("profiles").update({ display_name: displayName }).eq("id", userId);
    assert.equal(p.error, null, p.error?.message);
  }
  const client = createClient(url, anonKey, noPersist);
  const signedIn = await client.auth.signInWithPassword({ email, password });
  assert.equal(signedIn.error, null, signedIn.error?.message);
  return { client, userId };
}

async function beachId(slug: string) {
  const { data, error } = await admin.from("beaches").select("id, is_public").eq("slug", slug).single();
  assert.equal(error, null, error?.message);
  assert.equal(data!.is_public, true, `${slug} must be a public beach`);
  return data!.id as string;
}

/** Values built inside the vm realm have foreign prototypes; compare as plain data. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
function form(values: Record<string, string>) {
  const fd = new FormData();
  for (const [k, val] of Object.entries(values)) fd.set(k, val);
  return fd;
}
function eligibleNow(r: { data: unknown; error: { message: string } | null }) {
  assert.equal(r.error, null, r.error?.message);
  assert.equal(typeof r.data, "boolean");
  return r.data as boolean;
}

/**
 * The real service-role client with one Storage bucket method replaced, to
 * simulate a failing storage step. Everything else is the real client.
 */
function adminWithBucketMethod(
  method: "move" | "remove",
  replacement: (real: StorageBucket, ...args: never[]) => Promise<unknown>,
): SupabaseClient {
  const bind = <T extends object>(target: T, prop: string | symbol) => {
    const value = Reflect.get(target, prop);
    return typeof value === "function" ? value.bind(target) : value;
  };
  return new Proxy(admin, {
    get(target, prop) {
      if (prop !== "storage") return bind(target, prop);
      const storage = target.storage;
      return new Proxy(storage, {
        get(st, p) {
          if (p !== "from") return bind(st, p);
          return (id: string) => {
            const real = st.from(id);
            return new Proxy(real, {
              get(b, q) {
                return q === method ? (...args: never[]) => replacement(real, ...args) : bind(b, q);
              },
            });
          };
        },
      });
    },
  });
}

function adminWithMove(move: (real: StorageBucket, from: string, to: string) => Promise<MoveResult>): SupabaseClient {
  return adminWithBucketMethod("move", move);
}

/** A Storage signed URL shared before a hide: full GET and a Range read. */
async function fetchShared(signedUrl: string) {
  const full = await fetch(signedUrl);
  const fullBytes = Buffer.from(await full.arrayBuffer());
  const part = await fetch(signedUrl, { headers: { Range: "bytes=0-99" } });
  const partBytes = Buffer.from(await part.arrayBuffer());
  return { full: full.status, fullBytes, part: part.status, partBytes };
}
async function assertSharedUrlRevoked(signedUrl: string, label: string) {
  const r = await fetchShared(signedUrl);
  assert.ok(r.full >= 400, `${label}: full GET of a pre-hide signed URL must fail, got HTTP ${r.full}`);
  assert.ok(r.part >= 400, `${label}: Range GET of a pre-hide signed URL must fail, got HTTP ${r.part}`);
}
const HIDDEN_PREFIX = "hidden";
const hiddenPathFor = (mediaId: string, storagePath: string) =>
  `${HIDDEN_PREFIX}/${mediaId}/${storagePath.split("/").filter(Boolean).pop()}`;
async function adminBytes(path: string) {
  const r = await admin.storage.from("media-private").download(path);
  return r.error ? null : Buffer.from(await r.data!.arrayBuffer());
}

/** The anonymous visitor's view, through production modules only. */
async function visitorModules() {
  const gallery = await loadAppModule<GalleryLib>("@/lib/media/gallery", { client: visitor, admin });
  const route = await loadAppModule<ContentRoute>("@/app/api/media/[id]/content/route", { client: visitor, admin });
  const open = (id: string, headers: Record<string, string> = {}) =>
    route.GET(new Request(`http://127.0.0.1/api/media/${id}/content`, { headers }), { params: Promise.resolve({ id }) });
  return { gallery, open };
}

describe("TES simple MVP: photographer publishes, signed-out surfer finds and opens", () => {
  let photographer: { client: SupabaseClient; userId: string };
  let studio: StudioActions;
  let dominicalId: string;
  let photoId: string;
  let photoPath: string;
  let v: Awaited<ReturnType<typeof visitorModules>>;

  before(async () => {
    photographer = await signedInAccount("photographer", [], "TES Synthetic Photographer");
    studio = await loadStudioActions(photographer.client, photographer.userId, admin);
    dominicalId = await beachId(BEACH);
    await beachId(OTHER_BEACH);
    v = await visitorModules();
  });

  /** Receipts are owner-readable only (service_role has no grant by design). */
  async function publications(mediaId: string) {
    const { data, error } = await photographer.client
      .from("owner_media_publications")
      .select("media_id, published_at, withdrawn_at, blocked")
      .eq("media_id", mediaId);
    assert.equal(error, null, error?.message);
    return data!;
  }
  async function ownerRows() {
    const { data, error } = await admin.from("media_assets").select("id, status").eq("photographer_id", photographer.userId);
    assert.equal(error, null, error?.message);
    return data!;
  }

  it("TES-1: sign-in, reserve with beach + date, upload, finalize; draft stays private", async () => {
    const prepared = await studio.prepareMediaUploadAction({
      beachId: dominicalId,
      mimeType: "image/jpeg",
      sizeBytes: PHOTO.length,
      captureLocalDate: DATE,
      captureTakenLocal: null,
    });
    assert.equal(prepared.ok, true, prepared.message);
    assert.equal(prepared.storageBucket, "media-private");
    photoId = prepared.mediaId!;
    photoPath = prepared.storagePath!;
    assert.ok(photoPath.startsWith(`${photographer.userId}/`), "object lives in the owner's folder");

    const uploaded = await photographer.client.storage
      .from("media-private")
      .upload(photoPath, PHOTO, { contentType: "image/jpeg", upsert: false });
    assert.equal(uploaded.error, null, uploaded.error?.message);

    const finalized = await studio.finalizeMediaUploadAction({ mediaId: photoId });
    assert.equal(finalized.ok, true, finalized.message);

    // Retrying finalize changes nothing and creates nothing.
    const again = await studio.finalizeMediaUploadAction({ mediaId: photoId });
    assert.equal(again.ok, false);
    assert.deepEqual(await ownerRows(), [{ id: photoId, status: "ready" }]);

    // Ready but unpublished: invisible to a signed-out visitor everywhere.
    assert.deepEqual(await publications(photoId), []);
    const listed = await v.gallery.listPublicGalleryForBeach(BEACH, { captureLocalDate: DATE });
    assert.equal(listed.ok, true, listed.message);
    assert.equal(listed.items.some((i) => i.id === photoId), false, "draft is not listed");
    assert.equal((await v.open(photoId)).status, 404, "draft bytes are not served");
    const direct = await visitor.storage.from("media-private").download(photoPath);
    assert.ok(direct.error, "anonymous Storage download of a draft is refused");
  });

  it("TES-1: publish, then retried and concurrent publishes leave exactly one published item", async () => {
    const first = await studio.requestMediaPublicationAction(photoId);
    assert.equal(first.ok, true, first.message);

    const retries = await Promise.all([
      studio.requestMediaPublicationAction(photoId),
      studio.requestMediaPublicationAction(photoId),
      studio.requestMediaPublicationAction(photoId),
    ]);
    for (const r of retries) assert.equal(r.ok, true, `retry must not fail an already-published photo: ${r.message}`);

    const receipts = await publications(photoId);
    assert.equal(receipts.length, 1, "one publication receipt");
    assert.ok(receipts[0]!.published_at);
    assert.equal(receipts[0]!.withdrawn_at, null);
    assert.equal(receipts[0]!.blocked, false);
    assert.deepEqual(await ownerRows(), [{ id: photoId, status: "ready" }], "no duplicate media rows");

    const eligible = await visitor.rpc("public_media_eligible", { p_media_id: photoId });
    assert.equal(eligible.error, null, eligible.error?.message);
    assert.equal(eligible.data, true);
  });

  it("TES-2: signed-out visitor finds the photo by beach + date and opens it", async () => {
    const listed = await v.gallery.listPublicGalleryForBeach(BEACH, { captureLocalDate: DATE });
    assert.equal(listed.ok, true, listed.message);
    const mine = listed.items.filter((i) => i.id === photoId);
    assert.equal(mine.length, 1, "listed exactly once");
    assert.equal(mine[0]!.mediaType, "photo");
    assert.equal(mine[0]!.captureLocalDate, DATE);
    assert.equal(mine[0]!.beachSlug, BEACH);
    assert.equal(mine[0]!.photographerDisplayName, "TES Synthetic Photographer");
    assert.equal(mine[0]!.publicUrl, `/api/media/${photoId}/content`, "app proxy URL, never a Storage URL");

    const detail = await v.gallery.getPublicGalleryItem(photoId);
    assert.equal(detail.ok, true);

    const res = await v.open(photoId);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/jpeg");
    assert.match(res.headers.get("cache-control") ?? "", /no-store/);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PHOTO, "the exact uploaded bytes");

    // Raw Storage stays closed even for published media: bytes only via the app.
    assert.ok((await visitor.storage.from("media-private").download(photoPath)).error);
    assert.ok((await visitor.storage.from("media-private").createSignedUrl(photoPath, 60)).error);
  });

  it("TES-2: wrong date, wrong beach and empty results stay empty; bad dates are refused", async () => {
    const wrongDate = await v.gallery.listPublicGalleryForBeach(BEACH, { captureLocalDate: WRONG_DATE });
    assert.equal(wrongDate.ok, true);
    assert.deepEqual(plain(wrongDate.items), []);

    const wrongBeach = await v.gallery.listPublicGalleryForBeach(OTHER_BEACH, { captureLocalDate: DATE });
    assert.equal(wrongBeach.ok, true);
    assert.deepEqual(plain(wrongBeach.items), []);

    for (const bad of ["2026-02-30", "20-11-2026", "2026-11-20T00:00"]) {
      const r = await v.gallery.listPublicGalleryForBeach(BEACH, { captureLocalDate: bad });
      assert.equal(r.ok, false, `${bad} is refused`);
      assert.deepEqual(plain(r.items), []);
    }

    const missing = await v.gallery.getPublicGalleryItem(randomUUID());
    assert.equal(missing.ok, false);
    assert.equal((await v.open(randomUUID())).status, 404);
    assert.equal((await v.open("not-a-media-id")).status, 400);
  });

  let clipId: string;
  let clipPath: string;

  it("TES-1: a short clip publishes once; a retry reports already public", async () => {
    const prepared = await studio.prepareMediaUploadAction({
      beachId: dominicalId,
      mimeType: "video/mp4",
      sizeBytes: CLIP.length,
      captureLocalDate: DATE,
      captureTakenLocal: null,
    });
    assert.equal(prepared.ok, true, prepared.message);
    clipId = prepared.mediaId!;
    clipPath = prepared.storagePath!;
    const up = await photographer.client.storage
      .from("media-private")
      .upload(prepared.storagePath!, CLIP, { contentType: "video/mp4", upsert: false });
    assert.equal(up.error, null, up.error?.message);
    const fin = await studio.finalizeMediaUploadAction({ mediaId: clipId });
    assert.equal(fin.ok, true, fin.message);
    const pub = await studio.requestMediaPublicationAction(clipId);
    assert.equal(pub.ok, true, pub.message);
    const retry = (await studio.requestMediaPublicationAction(clipId)) as { ok: boolean; alreadyPublic?: boolean };
    assert.equal(retry.ok, true);
    assert.equal(retry.alreadyPublic, true);
    assert.equal((await publications(clipId)).length, 1);
  });

  it("TES-2: the signed-out visitor sees photo and clip for the date and plays the clip with Range", async () => {
    const listed = await v.gallery.listPublicGalleryForBeach(BEACH, { captureLocalDate: DATE });
    assert.equal(listed.ok, true, listed.message);
    const mine = listed.items.filter((i) => i.id === photoId || i.id === clipId);
    assert.deepEqual(plain(mine.map((i) => i.mediaType)).sort(), ["photo", "video"]);
    for (const i of listed.items) {
      assert.deepEqual(
        Object.keys(i).sort(),
        ["beachName", "beachSlug", "captureLocalDate", "durationSeconds", "heightPx", "id", "mediaType", "photographerDisplayName", "publicUrl", "widthPx"],
        "no storage path, owner id or internal status reaches the visitor",
      );
    }

    const full = await v.open(clipId);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("content-type"), "video/mp4");
    assert.equal(full.headers.get("accept-ranges"), "bytes");
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), CLIP);

    const part = await v.open(clipId, { Range: "bytes=0-99" });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), `bytes 0-99/${CLIP.length}`);
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), CLIP.subarray(0, 100));
  });

  let other: { client: SupabaseClient; userId: string };
  let reporter: { client: SupabaseClient; userId: string };
  let moderator: { client: SupabaseClient; userId: string };
  let ownerSignedUrl: string;
  let clipSignedUrl: string;

  it("TES-3: only the owner can change, unpublish, overwrite or remove the media", async () => {
    other = await signedInAccount("other");
    const before = await admin.from("media_assets").select("*").eq("id", photoId).single();

    const upd = await other.client.from("media_assets").update({ capture_local_date: WRONG_DATE }).eq("id", photoId).select("id");
    assert.ok(upd.error || (upd.data ?? []).length === 0, "non-owner row update affects nothing");
    assert.ok((await other.client.rpc("withdraw_owned_media_publication", { p_media_id: photoId })).error, "non-owner withdraw refused");
    assert.ok((await other.client.rpc("publish_owned_media", { p_media_id: photoId })).error, "non-owner publish refused");
    const otherStudio = await loadStudioActions(other.client, other.userId, admin);
    assert.equal((await otherStudio.requestMediaPublicationAction(photoId)).ok, false);

    assert.ok(
      (await other.client.storage.from("media-private").upload(photoPath, Buffer.from("x"), { contentType: "image/jpeg", upsert: true })).error,
      "non-owner overwrite refused",
    );
    await other.client.storage.from("media-private").remove([photoPath]);
    assert.ok((await other.client.storage.from("media-private").download(photoPath)).error, "non-owner download refused");
    assert.ok((await other.client.storage.from("media-private").createSignedUrl(photoPath, 60)).error, "non-owner signed URL refused");

    // The owner cannot moderate their own media either.
    const self = await photographer.client.from("media_assets").update({ moderation_status: "approved" }).eq("id", photoId).select("id");
    assert.ok(self.error || (self.data ?? []).length === 0, "owner cannot change moderation_status");

    const after = await admin.from("media_assets").select("*").eq("id", photoId).single();
    assert.deepEqual(after.data, before.data, "row unchanged");
    const stored = await admin.storage.from("media-private").download(photoPath);
    assert.equal(stored.error, null, "object still present after non-owner remove");
    assert.deepEqual(Buffer.from(await stored.data!.arrayBuffer()), PHOTO, "bytes unchanged");
    assert.equal(eligibleNow(await visitor.rpc("public_media_eligible", { p_media_id: photoId })), true);

    // The owner can mint Storage signed URLs for their own objects and share
    // them. Both work before any hide, including Range reads.
    const signed = await photographer.client.storage.from("media-private").createSignedUrl(photoPath, 600);
    assert.equal(signed.error, null, signed.error?.message);
    ownerSignedUrl = signed.data!.signedUrl;
    const signedClip = await photographer.client.storage.from("media-private").createSignedUrl(clipPath, 600);
    assert.equal(signedClip.error, null, signedClip.error?.message);
    clipSignedUrl = signedClip.data!.signedUrl;
    const photoBefore = await fetchShared(ownerSignedUrl);
    assert.equal(photoBefore.full, 200);
    assert.deepEqual(photoBefore.fullBytes, PHOTO);
    assert.equal(photoBefore.part, 206);
    const clipBefore = await fetchShared(clipSignedUrl);
    assert.equal(clipBefore.full, 200);
    assert.equal(clipBefore.part, 206);
    assert.deepEqual(clipBefore.partBytes, CLIP.subarray(0, 100));
  });

  let reportId: string;

  it("TES-3: a signed-in surfer reports the photo; a signed-out visitor is asked to sign in", async () => {
    reporter = await signedInAccount("reporter");
    const asVisitor = await loadAppModule<ReportActions>("@/app/actions/media-report", { client: visitor });
    const anon = await asVisitor.submitMediaReportAction({ ok: false, message: null }, form({ media_id: photoId, reason: "other" }));
    assert.deepEqual(plain(anon), { ok: false, message: "Sign in to report media." });

    const asReporter = await loadAppModule<ReportActions>("@/app/actions/media-report", { client: reporter.client, userId: reporter.userId });
    const sent = await asReporter.submitMediaReportAction(
      { ok: false, message: null },
      form({ media_id: photoId, reason: "inappropriate", details: "TES synthetic report" }),
    );
    assert.equal(sent.ok, true, sent.message ?? "");

    const { data, error } = await admin
      .from("moderation_reports")
      .select("id, status, reporter_id")
      .eq("target_table", "media_assets")
      .eq("target_id", photoId);
    assert.equal(error, null, error?.message);
    assert.equal(data!.length, 1);
    assert.equal(data![0]!.status, "open");
    assert.equal(data![0]!.reporter_id, reporter.userId);
    reportId = data![0]!.id;
    // Reporting alone hides nothing.
    assert.equal(eligibleNow(await visitor.rpc("public_media_eligible", { p_media_id: photoId })), true);
  });

  it("TES-3: non-moderators and visitors cannot hide", async () => {
    await assert.rejects(
      (await loadAppModule<ModActions>("@/app/actions/moderation-reports", { client: reporter.client, userId: reporter.userId, roles: [] }))
        .hideReportedMediaAction({ ok: false, message: null }, form({ media_id: photoId, report_id: reportId, notes: "x" })),
      /NEXT_REDIRECT_OR_NOT_FOUND/,
    );
    for (const c of [reporter.client, photographer.client, visitor]) {
      const r = await c.rpc("moderator_hide_media", { p_media_id: photoId, p_report_id: reportId, p_notes: "not allowed" });
      assert.ok(r.error, "direct hide refused");
    }
    assert.equal(eligibleNow(await visitor.rpc("public_media_eligible", { p_media_id: photoId })), true);
  });

  it("TES-3: resolving a report alone does not hide the footage", async () => {
    moderator = await signedInAccount("moderator", ["moderator"]);
    const asReporter = await loadAppModule<ReportActions>("@/app/actions/media-report", { client: reporter.client, userId: reporter.userId });
    const sent = await asReporter.submitMediaReportAction(
      { ok: false, message: null },
      form({ media_id: clipId, reason: "other", details: "TES synthetic clip report" }),
    );
    assert.equal(sent.ok, true, sent.message ?? "");
    const { data, error } = await admin
      .from("moderation_reports")
      .select("id")
      .eq("target_table", "media_assets")
      .eq("target_id", clipId);
    assert.equal(error, null, error?.message);
    assert.equal(data!.length, 1);
    const clipReportId = data![0]!.id as string;

    const mod = await loadAppModule<ModActions>("@/app/actions/moderation-reports", {
      client: moderator.client,
      userId: moderator.userId,
      roles: ["moderator"],
    });
    const resolved = await mod.triageModerationReportAction(
      { ok: false, message: null },
      form({ report_id: clipReportId, status: "resolved", notes: "TES synthetic: no violation" }),
    );
    assert.equal(resolved.ok, true, resolved.message ?? "");
    const report = await admin.from("moderation_reports").select("status").eq("id", clipReportId).single();
    assert.equal(report.data!.status, "resolved");

    // Footage untouched: still eligible, listed and playable; no hide audit.
    assert.equal(eligibleNow(await visitor.rpc("public_media_eligible", { p_media_id: clipId })), true);
    const row = await admin.from("media_assets").select("moderation_status").eq("id", clipId).single();
    assert.notEqual(row.data!.moderation_status, "removed");
    const listed = await v.gallery.listPublicGalleryForBeach(BEACH, { captureLocalDate: DATE });
    assert.equal(listed.items.some((i) => i.id === clipId), true);
    const res = await v.open(clipId);
    assert.equal(res.status, 200);
    await res.arrayBuffer();
    const hides = await admin.from("moderation_actions").select("id").eq("action_type", "media_hide").eq("target_id", clipId);
    assert.equal(hides.data!.length, 0);
  });

  it("TES-3: a moderator hides it; app and Storage close; shared links stop; retry is idempotent; owner cannot republish", async () => {
    // The hide action moves the private original with the server's
    // service-role client, so it gets the same admin client production uses.
    const mod = await loadAppModule<ModActions>("@/app/actions/moderation-reports", {
      client: moderator.client,
      userId: moderator.userId,
      roles: ["moderator"],
      admin,
    });
    const noReason = await mod.hideReportedMediaAction({ ok: false, message: null }, form({ media_id: photoId, report_id: reportId, notes: "" }));
    assert.equal(noReason.ok, false, "a recorded reason is required");

    const hidden = await mod.hideReportedMediaAction(
      { ok: false, message: null },
      form({ media_id: photoId, report_id: reportId, notes: "TES synthetic policy violation" }),
    );
    assert.deepEqual(plain(hidden), {
      ok: true,
      message: "Media hidden from the public gallery with an audit entry. Links shared before the hide no longer work.",
    });

    // App: gone from the beach/date list, the viewer lookup and the content proxy.
    const listed = await v.gallery.listPublicGalleryForBeach(BEACH, { captureLocalDate: DATE });
    assert.equal(listed.items.some((i) => i.id === photoId), false);
    assert.equal(listed.items.some((i) => i.id === clipId), true, "the clip is unaffected");
    assert.equal((await v.gallery.getPublicGalleryItem(photoId)).ok, false);
    const proxied = await v.open(photoId);
    assert.equal(proxied.status, 404, "the app URL handed out before the hide stops working at once");
    assert.equal(eligibleNow(await visitor.rpc("public_media_eligible", { p_media_id: photoId })), false);
    // Storage: a signed URL the owner shared before the hide stops serving, full and Range.
    await assertSharedUrlRevoked(ownerSignedUrl, "photo");
    // The private original is retained, byte for byte, outside the owner's folder.
    const hiddenPath = hiddenPathFor(photoId, photoPath);
    assert.deepEqual(await adminBytes(hiddenPath), PHOTO, "original retained privately");
    assert.equal(await adminBytes(photoPath), null, "nothing left at the shared path");
    // Nobody but moderators and server code can reach the hidden copy.
    for (const c of [visitor, photographer.client, other.client, reporter.client]) {
      assert.ok((await c.storage.from("media-private").download(hiddenPath)).error, "hidden copy closed");
      assert.ok((await c.storage.from("media-private").createSignedUrl(hiddenPath, 60)).error, "no signed URL for the hidden copy");
    }
    const modRead = await moderator.client.storage.from("media-private").download(hiddenPath);
    assert.equal(modRead.error, null, "moderators keep private read for review");
    // The owner cannot put bytes back where the shared link points.
    for (const upsert of [false, true]) {
      const back = await photographer.client.storage
        .from("media-private")
        .upload(photoPath, PHOTO, { contentType: "image/jpeg", upsert });
      assert.ok(back.error, `owner re-upload to the hidden item's path refused (upsert ${upsert})`);
    }
    await assertSharedUrlRevoked(ownerSignedUrl, "photo after re-upload attempt");

    const row = await admin.from("media_assets").select("moderation_status, status").eq("id", photoId).single();
    assert.deepEqual(row.data, { moderation_status: "removed", status: "ready" });
    const [receipt] = await publications(photoId);
    assert.equal(receipt!.blocked, true);
    const report = await admin.from("moderation_reports").select("status").eq("id", reportId).single();
    assert.equal(report.data!.status, "resolved");
    const audit = async () =>
      (await admin.from("moderation_actions").select("action_type, target_id, moderator_id").in("target_id", [photoId, reportId])).data!;
    const firstAudit = await audit();
    assert.deepEqual(
      firstAudit.map((a) => a.action_type).sort(),
      ["media_hide", "report_triage"],
    );
    assert.ok(firstAudit.every((a) => a.moderator_id === moderator.userId));

    // Retry: nothing changes, no new audit.
    const again = await mod.hideReportedMediaAction(
      { ok: false, message: null },
      form({ media_id: photoId, report_id: reportId, notes: "TES synthetic retry" }),
    );
    assert.deepEqual(plain(again), { ok: true, message: "This media was already hidden. Nothing changed." });
    assert.equal((await audit()).length, 2);
    assert.deepEqual(await adminBytes(hiddenPath), PHOTO, "retry keeps the original");

    // Owner cannot bring it back.
    const republish = await studio.requestMediaPublicationAction(photoId);
    assert.equal(republish.ok, false);
    assert.equal(eligibleNow(await visitor.rpc("public_media_eligible", { p_media_id: photoId })), false);
    // A new visitor report on hidden media is refused.
    const asReporter = await loadAppModule<ReportActions>("@/app/actions/media-report", { client: reporter.client, userId: reporter.userId });
    assert.equal((await asReporter.submitMediaReportAction({ ok: false, message: null }, form({ media_id: photoId, reason: "other" }))).ok, false);

  });

  it("TES-3: hide is bound to its own report; an interrupted video hide keeps the original and a retry secures it", async () => {
    const asMod = (adminClient: SupabaseClient) =>
      loadAppModule<ModActions>("@/app/actions/moderation-reports", {
        client: moderator.client,
        userId: moderator.userId,
        roles: ["moderator"],
        admin: adminClient,
      });

    // A report about different media cannot be used to hide this clip.
    const mismatched = await (await asMod(admin)).hideReportedMediaAction(
      { ok: false, message: null },
      form({ media_id: clipId, report_id: reportId, notes: "TES synthetic mismatched report" }),
    );
    assert.deepEqual(plain(mismatched), { ok: false, message: "Media or report not found." });
    assert.equal(eligibleNow(await visitor.rpc("public_media_eligible", { p_media_id: clipId })), true, "nothing changed");

    // 1. The storage step fails: the clip is hidden in the app, the action says the
    //    file is not secured, and the original is untouched at its path.
    let moveCalls = 0;
    const failing = await asMod(adminWithMove(async () => {
      moveCalls += 1;
      return { data: null, error: new Error("TES synthetic interrupted move") } as unknown as MoveResult;
    }));
    const interrupted = await failing.hideReportedMediaAction(
      { ok: false, message: null },
      form({ media_id: clipId, notes: "TES synthetic clip violation" }),
    );
    assert.equal(moveCalls, 1);
    assert.equal(interrupted.ok, false);
    assert.match(interrupted.message ?? "", /not secured yet/);
    assert.equal(eligibleNow(await visitor.rpc("public_media_eligible", { p_media_id: clipId })), false);
    assert.equal((await v.open(clipId)).status, 404, "app URL closed regardless");
    assert.deepEqual(await adminBytes(clipPath), CLIP, "original kept at its path");
    assert.equal(await adminBytes(hiddenPathFor(clipId, clipPath)), null);

    // 2. Retry where the move commits but its reply is lost: reported as secured.
    const lostReply = await asMod(adminWithMove(async (real, from, to) => {
      const r = await real.move(from, to);
      assert.equal(r.error, null, r.error?.message);
      return { data: null, error: new Error("TES synthetic lost reply") } as unknown as MoveResult;
    }));
    const retried = await lostReply.secureHiddenMediaAction({ ok: false, message: null }, form({ media_id: clipId }));
    assert.deepEqual(plain(retried), {
      ok: true,
      message: "The stored file is secured. Links shared before the hide no longer work.",
    });
    await assertSharedUrlRevoked(clipSignedUrl, "video");
    assert.deepEqual(await adminBytes(hiddenPathFor(clipId, clipPath)), CLIP, "video original retained byte for byte");
    assert.equal(await adminBytes(clipPath), null);

    // 3. Further retries change nothing and never lose the original.
    const real = await asMod(admin);
    const secureAgain = await real.secureHiddenMediaAction({ ok: false, message: null }, form({ media_id: clipId }));
    assert.equal(secureAgain.ok, true);
    const hideAgain = await real.hideReportedMediaAction(
      { ok: false, message: null },
      form({ media_id: clipId, notes: "TES synthetic retry" }),
    );
    assert.deepEqual(plain(hideAgain), { ok: true, message: "This media was already hidden. Nothing changed." });
    assert.deepEqual(await adminBytes(hiddenPathFor(clipId, clipPath)), CLIP);
    await assertSharedUrlRevoked(clipSignedUrl, "video after retries");
    const hides = await admin.from("moderation_actions").select("id").eq("action_type", "media_hide").eq("target_id", clipId);
    assert.equal(hides.data!.length, 1, "one hide audit for the clip");

    // Securing unknown media is refused and moves nothing.
    const notHidden = await real.secureHiddenMediaAction({ ok: false, message: null }, form({ media_id: randomUUID() }));
    assert.deepEqual(plain(notHidden), { ok: false, message: "Media not found." });
  });

  let freshId: string;

  it("TES-3: a fresh upload after a hide is a separate record and publishes normally", async () => {
    const prepared = await studio.prepareMediaUploadAction({
      beachId: dominicalId,
      mimeType: "image/jpeg",
      sizeBytes: PHOTO.length,
      captureLocalDate: DATE,
      captureTakenLocal: null,
    });
    assert.equal(prepared.ok, true, prepared.message);
    freshId = prepared.mediaId!;
    assert.notEqual(freshId, photoId, "a new media record");
    assert.notEqual(prepared.storagePath, photoPath, "a new storage object");
    const uploaded = await photographer.client.storage
      .from("media-private")
      .upload(prepared.storagePath!, PHOTO, { contentType: "image/jpeg", upsert: false });
    assert.equal(uploaded.error, null, uploaded.error?.message);
    assert.equal((await studio.finalizeMediaUploadAction({ mediaId: freshId })).ok, true);
    const published = await studio.requestMediaPublicationAction(freshId);
    assert.equal(published.ok, true, published.message);

    const listed = await v.gallery.listPublicGalleryForBeach(BEACH, { captureLocalDate: DATE });
    assert.equal(listed.items.some((i) => i.id === freshId), true, "fresh record is discoverable");
    assert.equal(listed.items.some((i) => i.id === photoId), false, "hidden record stays hidden");
    const res = await v.open(freshId);
    assert.equal(res.status, 200);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PHOTO);
    assert.equal((await v.open(photoId)).status, 404);
  });

  /** Every object below a media-private/media-public/avatars folder; a Storage error fails the test. */
  async function objectsUnder(folder: string, bucket = "media-private"): Promise<string[]> {
    const { data, error } = await admin.storage.from(bucket).list(folder, { limit: 100 });
    assert.equal(error, null, error?.message);
    const found: string[] = [];
    for (const e of data!) {
      const path = `${folder}/${e.name}`;
      if (e.id === null) found.push(...(await objectsUnder(path, bucket)));
      else found.push(path);
    }
    return found;
  }
  const failedRemove = () =>
    adminWithBucketMethod("remove", async () => ({ data: null, error: new Error("TES synthetic Storage outage") }));
  /** Deleted accounts whose cleanup is due. Accounts that exist (an intent, or a re-created SQL fixture) are not. */
  const dueCleanups = async () => {
    const due = await admin.rpc("due_account_storage_cleanups");
    assert.equal(due.error, null, due.error?.message);
    return due.data as string[];
  };
  /** Runs a moderator cleanup that must finish every due record. */
  const cleanupFinishesAll = async (run: () => Promise<FormState>) => {
    const result = await run();
    assert.equal(result.ok, true, result.message ?? "");
    assert.deepEqual(await dueCleanups(), []);
  };
  /** The record of an account that stays: only an intent, holding these ids, and never due. */
  const onlyAnIntent = async (userId: string, ids: string[], why: string) => {
    const rows = await cleanupRecords(userId);
    assert.deepEqual(rows.map((r) => r.deleted_at), [null], why);
    assert.deepEqual([...rows[0]!.media_ids].sort(), [...ids].sort(), why);
    assert.equal((await dueCleanups()).includes(userId), false, why);
  };
  /** Tries to store a media record with this id for `as`, as that user and as the service role. */
  const idIsRefused = async (id: string, as: { client: SupabaseClient; userId: string }, why: string) => {
    for (const client of [as.client, admin]) {
      const row = {
        id,
        photographer_id: as.userId,
        beach_id: dominicalId,
        media_type: "photo",
        storage_bucket: "media-private",
        storage_path: `${as.userId}/tes-reuse-${crypto.randomUUID()}.jpg`,
        visibility: "private",
        moderation_status: "pending",
        status: "uploading",
        capture_local_date: DATE,
        declared_byte_size: PHOTO.length,
        content_type: "image/jpeg",
      };
      const reused = await client.from("media_assets").insert(row);
      assert.equal(reused.error?.code, "23505", `${why}: ${reused.error?.message ?? "inserted"}`);
      // The same record with an unused id is accepted, so only the id was refused.
      const freshRow = { ...row, id: crypto.randomUUID() };
      const control = await client.from("media_assets").insert(freshRow);
      assert.equal(control.error, null, control.error?.message);
      const removed = await admin.from("media_assets").delete().eq("id", freshRow.id);
      assert.equal(removed.error, null, removed.error?.message);
    }
    assert.equal((await admin.from("media_assets").select("id").eq("id", id).eq("photographer_id", as.userId)).data!.length, 0, why);
  };

  const deletionActions = (as: { client: SupabaseClient; userId: string } | null, adminClient: SupabaseClient = admin) =>
    loadAppModule<DeletionActions>("@/app/actions/owner-deletion", {
      client: as?.client ?? visitor,
      userId: as?.userId ?? null,
      admin: adminClient,
    });
  /** The real admin client with only Auth's deleteUser replaced. */
  const withDeleteUser = (base: SupabaseClient, deleteUser: (id: string) => Promise<unknown>) =>
    new Proxy(base, {
      get(target, prop) {
        if (prop === "auth") return { admin: { getUserById: (id: string) => admin.auth.admin.getUserById(id), deleteUser } };
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  async function cleanupRecords(userId: string) {
    const { data, error } = await admin.from("account_storage_cleanups").select("media_ids, check_after, deleted_at").eq("user_id", userId);
    assert.equal(error, null, error?.message);
    return data!;
  }
  const idle: FormState = { ok: false, message: null };
  const deleteForm = (id: string) => form({ media_id: id, confirm: "yes" });
  async function mediaRow(id: string) {
    const { data, error } = await admin.from("media_assets").select("id").eq("id", id);
    assert.equal(error, null, error?.message);
    return data!.length;
  }
  async function hideAudits(ids: string[]) {
    const { data, error } = await admin.from("moderation_actions").select("id").eq("action_type", "media_hide").in("target_id", ids);
    assert.equal(error, null, error?.message);
    return data!.length;
  }
  /** Reserve, upload, finalize and publish one photo through the Studio actions. */
  async function publishPhoto(as: { client: SupabaseClient; userId: string }) {
    const s = await loadStudioActions(as.client, as.userId, admin);
    const prepared = await s.prepareMediaUploadAction({
      beachId: dominicalId,
      mimeType: "image/jpeg",
      sizeBytes: PHOTO.length,
      captureLocalDate: DATE,
      captureTakenLocal: null,
    });
    assert.equal(prepared.ok, true, prepared.message);
    const id = prepared.mediaId!;
    const path = prepared.storagePath!;
    const up = await as.client.storage.from("media-private").upload(path, PHOTO, { contentType: "image/jpeg", upsert: false });
    assert.equal(up.error, null, up.error?.message);
    assert.equal((await s.finalizeMediaUploadAction({ mediaId: id })).ok, true);
    const pub = await s.requestMediaPublicationAction(id);
    assert.equal(pub.ok, true, pub.message);
    return { id, path };
  }
  async function hide(id: string, adminClient: SupabaseClient = admin) {
    const mod = await loadAppModule<ModActions>("@/app/actions/moderation-reports", {
      client: moderator.client,
      userId: moderator.userId,
      roles: ["moderator"],
      admin: adminClient,
    });
    return mod.hideReportedMediaAction(idle, form({ media_id: id, notes: "TES synthetic policy violation" }));
  }

  it("TES-3: owner deletion of a hidden upload is refused for anyone else, without confirmation, and for visible media", async () => {
    await assert.rejects((await deletionActions(null)).deleteHiddenUploadAction(idle, deleteForm(photoId)), /NEXT_REDIRECT_OR_NOT_FOUND/);
    for (const as of [other, reporter, moderator]) {
      const r = await (await deletionActions(as)).deleteHiddenUploadAction(idle, deleteForm(photoId));
      assert.deepEqual(plain(r), { ok: false, message: "Upload not found for your account. It may already be deleted." });
    }
    const mine = await deletionActions(photographer);
    const unconfirmed = await mine.deleteHiddenUploadAction(idle, form({ media_id: photoId }));
    assert.equal(unconfirmed.ok, false);
    const visible = await mine.deleteHiddenUploadAction(idle, deleteForm(freshId));
    assert.deepEqual(plain(visible), { ok: false, message: "Only uploads hidden by moderation can be deleted here." });
    assert.equal(await mediaRow(photoId), 1);
    assert.equal(await mediaRow(freshId), 1);
    assert.deepEqual(await adminBytes(hiddenPathFor(photoId, photoPath)), PHOTO, "hidden original untouched");
    assert.equal((await v.open(freshId)).status, 200, "visible media untouched");
  });

  it("TES-3: a Storage failure during owner deletion keeps the record and the hidden original", async () => {
    const r = await (await deletionActions(photographer, failedRemove())).deleteHiddenUploadAction(idle, deleteForm(photoId));
    assert.deepEqual(plain(r), {
      ok: false,
      message: "Could not confirm the stored file was removed, so this upload stays listed. Try again.",
    });
    assert.equal(await mediaRow(photoId), 1, "record kept for a retry");
    assert.deepEqual(await adminBytes(hiddenPathFor(photoId, photoPath)), PHOTO);
  });

  it("TES-3: owner deletion of a hidden photo and clip removes the hidden originals from Storage", async () => {
    const audits = await hideAudits([photoId, clipId]);
    assert.equal(audits, 2);
    const mine = await deletionActions(photographer);
    for (const [id, path, bytes, signedUrl] of [
      [photoId, photoPath, PHOTO, ownerSignedUrl],
      [clipId, clipPath, CLIP, clipSignedUrl],
    ] as const) {
      assert.deepEqual(await objectsUnder(`${HIDDEN_PREFIX}/${id}`), [hiddenPathFor(id, path)], "present before deletion");
      assert.deepEqual(await adminBytes(hiddenPathFor(id, path)), bytes);

      const r = await mine.deleteHiddenUploadAction(idle, deleteForm(id));
      assert.deepEqual(plain(r), { ok: true, message: "Upload deleted. Its stored file was removed." });

      assert.deepEqual(await objectsUnder(`${HIDDEN_PREFIX}/${id}`), [], "hidden original removed from Storage");
      assert.equal(await adminBytes(hiddenPathFor(id, path)), null, "hidden original cannot be downloaded");
      assert.equal(await adminBytes(path), null, "nothing at the owner path");
      assert.ok((await moderator.client.storage.from("media-private").download(hiddenPathFor(id, path))).error);
      assert.equal(await mediaRow(id), 0, "record deleted");
      await assertSharedUrlRevoked(signedUrl, `${id} after owner deletion`);

      // The vacated path stays closed to its owner, so the shared link cannot come back.
      const type = { contentType: path === clipPath ? "video/mp4" : "image/jpeg" };
      const mineBucket = photographer.client.storage.from("media-private");
      for (const upsert of [false, true]) {
        assert.ok((await mineBucket.upload(path, bytes, { ...type, upsert })).error, `re-upload refused (upsert ${upsert})`);
      }
      const spare = `${photographer.userId}/tes-spare-${id}${path.slice(path.lastIndexOf("."))}`;
      const spareUp = await mineBucket.upload(spare, bytes, type);
      assert.equal(spareUp.error, null, `an unrelated path still works: ${spareUp.error?.message}`);
      assert.ok((await mineBucket.move(spare, path)).error, "moving another file onto it is refused");
      assert.equal(await adminBytes(path), null, "nothing at the owner path after re-upload attempts");
      await assertSharedUrlRevoked(signedUrl, `${id} after re-upload attempts`);
      assert.equal((await admin.storage.from("media-private").remove([spare])).error, null);

      const again = await mine.deleteHiddenUploadAction(idle, deleteForm(id));
      assert.deepEqual(plain(again), { ok: false, message: "Upload not found for your account. It may already be deleted." });
    }
    assert.equal(await hideAudits([photoId, clipId]), audits, "moderation audit kept");
    const kept = await v.open(freshId);
    assert.equal(kept.status, 200, "the owner's other upload is untouched");
    assert.deepEqual(Buffer.from(await kept.arrayBuffer()), PHOTO);
  });

  it("TES-3: owner deletion also removes an original whose hide was interrupted", async () => {
    const p = await publishPhoto(photographer);
    const interrupted = await hide(p.id, adminWithMove(async () =>
      ({ data: null, error: new Error("TES synthetic interrupted move") }) as unknown as MoveResult));
    assert.equal(interrupted.ok, false);
    assert.deepEqual(await adminBytes(p.path), PHOTO, "still at the owner path");
    const r = await (await deletionActions(photographer)).deleteHiddenUploadAction(idle, deleteForm(p.id));
    assert.equal(r.ok, true, r.message ?? "");
    assert.equal(await adminBytes(p.path), null);
    assert.deepEqual(await objectsUnder(`${HIDDEN_PREFIX}/${p.id}`), []);
    assert.equal(await mediaRow(p.id), 0);
  });

  it("TES-3: account deletion removes hidden originals and every stored file, and nobody else's", async () => {
    const leaver = await signedInAccount("leaver", [], "TES Synthetic Leaver");
    const hiddenPhoto = await publishPhoto(leaver);
    const interrupted = await publishPhoto(leaver);
    const visible = await publishPhoto(leaver);
    const bystander = await publishPhoto(other);
    const avatar = `${leaver.userId}/avatar.jpg`;
    const av = await leaver.client.storage.from("avatars").upload(avatar, PHOTO, { contentType: "image/jpeg" });
    assert.equal(av.error, null, av.error?.message);
    const signed = await leaver.client.storage.from("media-private").createSignedUrl(hiddenPhoto.path, 600);
    assert.equal(signed.error, null, signed.error?.message);

    for (const p of [hiddenPhoto, bystander]) {
      const h = await hide(p.id);
      assert.equal(h.ok, true, h.message ?? "");
      assert.deepEqual(await adminBytes(hiddenPathFor(p.id, p.path)), PHOTO, "hidden original present before deletion");
    }
    assert.equal((await hide(interrupted.id, adminWithMove(async () =>
      ({ data: null, error: new Error("TES synthetic interrupted move") }) as unknown as MoveResult))).ok, false);
    const audits = await hideAudits([hiddenPhoto.id, interrupted.id]);
    assert.equal(audits, 2);
    const ownedBefore = (await objectsUnder(leaver.userId)).sort();
    assert.deepEqual(ownedBefore, [interrupted.path, visible.path].sort());

    const confirm = form({ confirmation: "DELETE" });
    const untouched = async (why: string) => {
      const user = await admin.auth.admin.getUserById(leaver.userId);
      assert.equal(user.error, null, `${why}: account kept`);
      assert.deepEqual((await objectsUnder(leaver.userId)).sort(), ownedBefore, why);
      assert.deepEqual(await adminBytes(hiddenPathFor(hiddenPhoto.id, hiddenPhoto.path)), PHOTO, why);
    };

    // Refusals change nothing: signed out, unconfirmed, and a moderator's own account.
    await assert.rejects((await deletionActions(null)).deleteAccountAction(idle, confirm), /NEXT_REDIRECT_OR_NOT_FOUND/);
    for (const bad of [form({}), form({ confirmation: "delete" }), form({ confirmation: "yes", user_id: leaver.userId })]) {
      assert.deepEqual(plain(await (await deletionActions(leaver)).deleteAccountAction(idle, bad)), { ok: false, message: "Type DELETE to confirm." });
    }
    const asModerator = await (await deletionActions(moderator)).deleteAccountAction(idle, confirm);
    assert.equal(asModerator.ok, false);
    assert.match(asModerator.message ?? "", /Nothing was deleted/);
    assert.equal((await admin.auth.admin.getUserById(moderator.userId)).error, null);
    // Auth cannot delete someone who filed a report: refused before anything starts.
    const reporterAvatar = `${reporter.userId}/avatar.jpg`;
    const ra = await reporter.client.storage.from("avatars").upload(reporterAvatar, PHOTO, { contentType: "image/jpeg" });
    assert.equal(ra.error, null, ra.error?.message);
    const asReporter = await (await deletionActions(reporter)).deleteAccountAction(idle, confirm);
    assert.equal(asReporter.ok, false);
    assert.match(asReporter.message ?? "", /Nothing was deleted/);
    assert.equal((await admin.auth.admin.getUserById(reporter.userId)).error, null);
    assert.deepEqual(await objectsUnder(reporter.userId, "avatars"), [reporterAvatar], "reporter's files kept");
    await untouched("after refusals");

    // Auth does not delete the account: every file and record stays.
    const failed = await (await deletionActions(leaver, withDeleteUser(admin, async () =>
      ({ data: { user: null }, error: { message: "TES synthetic Auth failure", status: 500 } })))).deleteAccountAction(idle, confirm);
    assert.deepEqual(plain(failed), { ok: false, message: "Your account was not deleted and no files were removed. Try again." });
    await untouched("after an Auth failure");
    assert.equal(await mediaRow(hiddenPhoto.id), 1);
    await onlyAnIntent(leaver.userId, [hiddenPhoto.id, interrupted.id, visible.id], "after an Auth failure");
    // A moderator cleanup does not touch an account that stays.
    const cleanupNow = await loadAppModule<{ finishAccountCleanupsAction(): Promise<FormState> }>("@/app/actions/account-cleanup", {
      client: moderator.client,
      userId: moderator.userId,
      roles: ["moderator"],
      admin,
    });
    await cleanupFinishesAll(() => cleanupNow.finishAccountCleanupsAction());
    await untouched("after a moderator cleanup");

    // A second device, whose access token is still valid after the account is gone.
    // The action only signs out its own session, so this one is never cleared locally.
    const session = await leaver.client.auth.getSession();
    const token = session.data.session!.access_token;
    const device = createClient(url, anonKey, { ...noPersist, global: { headers: { Authorization: `Bearer ${token}` } } });
    const probe = `${leaver.userId}/tes-probe.jpg`;
    for (const bucket of ["media-private", "avatars"]) {
      const before = await device.storage.from(bucket).upload(probe, PHOTO, { contentType: "image/jpeg" });
      assert.equal(before.error, null, `${bucket}: the token works before deletion: ${before.error?.message}`);
      assert.equal((await admin.storage.from(bucket).remove([probe])).error, null);
    }

    // Retry succeeds.
    const done = await (await deletionActions(leaver)).deleteAccountAction(idle, confirm);
    assert.deepEqual(plain(done), { ok: true, message: "Account deleted. Your stored files were removed.", redirectTo: "/" });
    for (const p of [hiddenPhoto, interrupted, visible]) {
      assert.deepEqual(await objectsUnder(`${HIDDEN_PREFIX}/${p.id}`), [], "no hidden original left in Storage");
      assert.equal(await adminBytes(hiddenPathFor(p.id, p.path)), null);
      assert.equal(await adminBytes(p.path), null);
      assert.equal(await mediaRow(p.id), 0);
      assert.equal((await v.open(p.id)).status, 404);
    }
    for (const bucket of ["media-private", "media-public", "avatars"]) {
      assert.deepEqual(await objectsUnder(leaver.userId, bucket), [], `${bucket} folder empty`);
    }
    await assertSharedUrlRevoked(signed.data!.signedUrl, "photo after account deletion");
    assert.equal((await admin.auth.admin.getUserById(leaver.userId)).error?.status, 404, "Auth user deleted");
    const profile = await admin.from("profiles").select("id").eq("id", leaver.userId);
    assert.equal(profile.error, null, profile.error?.message);
    assert.equal(profile.data!.length, 0, "profile deleted");
    assert.equal(await hideAudits([hiddenPhoto.id, interrupted.id]), audits, "moderation audit kept");

    // The token that outlives the account cannot store private media, at a new or an old path.
    assert.ok(JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()).exp * 1000 > Date.now(), "token unexpired");
    for (const path of [probe, visible.path, hiddenPhoto.path]) {
      for (const upsert of [false, true]) {
        const late = await device.storage.from("media-private").upload(path, PHOTO, { contentType: "image/jpeg", upsert });
        assert.ok(late.error, `leftover token cannot upload ${path} (upsert ${upsert})`);
      }
    }
    assert.deepEqual(await objectsUnder(leaver.userId), [], "media-private still empty");
    await assertSharedUrlRevoked(signed.data!.signedUrl, "photo after leftover-token uploads");
    // The avatars policy checks the folder only, so whatever lands there must go in the later check.
    const lateAvatar = await device.storage.from("avatars").upload(avatar, PHOTO, { contentType: "image/jpeg" });
    assert.deepEqual(await objectsUnder(leaver.userId, "avatars"), lateAvatar.error ? [] : [avatar], "the late avatar's result matches Storage");
    console.log(`TES-3 leftover-token avatar upload: ${lateAvatar.error ? `refused (${lateAvatar.error.message})` : "stored"}`);
    const stray = await admin.storage.from("avatars").upload(probe, PHOTO, { contentType: "image/jpeg" });
    assert.equal(stray.error, null, stray.error?.message);
    const aged = await admin
      .from("account_storage_cleanups")
      .update({
        deleted_at: new Date(Date.now() - 25 * 3_600_000).toISOString(),
        check_after: new Date(Date.now() - 60_000).toISOString(),
      })
      .eq("user_id", leaver.userId)
      .select("user_id");
    assert.equal(aged.error, null, aged.error?.message);
    assert.equal(aged.data!.length, 1, "the record is still open for the later check");
    const laterCheck = await loadAppModule<{ finishAccountCleanupsAction(): Promise<FormState> }>("@/app/actions/account-cleanup", {
      client: moderator.client,
      userId: moderator.userId,
      roles: ["moderator"],
      admin,
    });
    assert.ok((await dueCleanups()).includes(leaver.userId), "the leaver's record is due");
    await cleanupFinishesAll(() => laterCheck.finishAccountCleanupsAction());
    assert.deepEqual(await objectsUnder(leaver.userId, "avatars"), [], "late files removed");
    const closed = await admin.from("account_storage_cleanups").select("user_id").eq("user_id", leaver.userId);
    assert.equal(closed.error, null, closed.error?.message);
    assert.equal(closed.data!.length, 0, "record closed after the later check");

    // Other accounts keep their hidden and visible media.
    assert.deepEqual(await adminBytes(hiddenPathFor(bystander.id, bystander.path)), PHOTO, "another account's hidden original kept");
    assert.equal(await mediaRow(bystander.id), 1);
    assert.equal((await v.open(freshId)).status, 200);
  });

  it("TES-3: media hidden mid-deletion and a failed final cleanup are finished by a moderator", async () => {
    const leaver = await signedInAccount("leaver-late", [], "TES Synthetic Late Leaver");
    const first = await publishPhoto(leaver);
    let outage = false;
    let late: { id: string; path: string } | null = null;
    // Between the check and the deletion: a new upload is published and hidden.
    // Storage stops removing once the account is gone.
    const flaky = adminWithBucketMethod("remove", (real, ...args) =>
      outage
        ? Promise.resolve({ data: null, error: new Error("TES synthetic Storage outage") })
        : real.remove(...(args as unknown as [string[]])));
    const racing = withDeleteUser(flaky, async (id) => {
      late = await publishPhoto(leaver);
      assert.equal((await hide(late.id)).ok, true);
      const deleted = await admin.auth.admin.deleteUser(id);
      outage = true;
      return deleted;
    });
    const r = await (await deletionActions(leaver, racing)).deleteAccountAction(idle, form({ confirmation: "DELETE" }));
    assert.equal(r.ok, false);
    assert.equal(r.accountDeleted, true, r.message ?? "");
    assert.equal(r.redirectTo, undefined);
    const gone = (await admin.auth.admin.getUserById(leaver.userId)).error;
    assert.equal(gone?.status, 404, "account is gone");
    assert.equal(gone?.code, "user_not_found", "the code the cleanup requires before it removes files");
    assert.ok(late);
    const { id, path } = late as { id: string; path: string };
    assert.deepEqual(await adminBytes(hiddenPathFor(id, path)), PHOTO, "the late hidden original is still stored");
    assert.deepEqual(await adminBytes(first.path), PHOTO, "the earlier file is still stored");
    assert.equal((await v.open(first.id)).status, 404, "but no longer served");
    const recorded = await admin.from("account_storage_cleanups").select("media_ids").eq("user_id", leaver.userId).single();
    assert.equal(recorded.error, null, recorded.error?.message);
    assert.deepEqual([...recorded.data!.media_ids].sort(), [first.id, id].sort());
    for (const who of [visitor, photographer.client, moderator.client]) {
      assert.ok((await who.from("account_storage_cleanups").select("user_id")).error, "no client can read cleanups");
    }

    const cleanup = (roles: string[]) =>
      loadAppModule<{ finishAccountCleanupsAction(): Promise<FormState> }>("@/app/actions/account-cleanup", {
        client: moderator.client,
        userId: moderator.userId,
        roles,
        admin,
      });
    await assert.rejects((await cleanup([])).finishAccountCleanupsAction(), /NEXT_REDIRECT_OR_NOT_FOUND/);
    assert.ok((await dueCleanups()).includes(leaver.userId), "the leaver's record is due");
    const asModerator = await cleanup(["moderator"]);
    await cleanupFinishesAll(() => asModerator.finishAccountCleanupsAction());
    assert.equal(await adminBytes(hiddenPathFor(id, path)), null, "late hidden original removed");
    assert.deepEqual(await objectsUnder(`${HIDDEN_PREFIX}/${id}`), []);
    assert.deepEqual(await objectsUnder(leaver.userId), []);
    const after = await admin.from("account_storage_cleanups").select("check_after").eq("user_id", leaver.userId).single();
    assert.ok(Date.parse(after.data!.check_after) > Date.now(), "one more check stays scheduled for late uploads");
  });

  it("TES-3: a deletion the real Auth refuses keeps every file, and the owner can still use them", async () => {
    const owner = await signedInAccount("refused", [], "TES Synthetic Refused");
    const kept = await publishPhoto(owner);
    const hiddenOne = await publishPhoto(owner);
    assert.equal((await hide(hiddenOne.id)).ok, true);
    const avatar = `${owner.userId}/avatar.jpg`;
    const av = await owner.client.storage.from("avatars").upload(avatar, PHOTO, { contentType: "image/jpeg" });
    assert.equal(av.error, null, av.error?.message);

    // The owner files a report after the check passed; the real Auth then refuses.
    let authError: { status?: number } | null = null;
    const late = withDeleteUser(admin, async (id) => {
      const reports = await loadAppModule<ReportActions>("@/app/actions/media-report", { client: owner.client, userId: owner.userId });
      const sent = await reports.submitMediaReportAction(idle, form({ media_id: freshId, reason: "other", details: "TES synthetic late report" }));
      assert.equal(sent.ok, true, sent.message ?? "");
      const result = await admin.auth.admin.deleteUser(id);
      authError = result.error;
      return result;
    });
    const r = await (await deletionActions(owner, late)).deleteAccountAction(idle, form({ confirmation: "DELETE" }));
    assert.ok(authError, "the real database constraint refused the deletion");
    assert.deepEqual(plain(r), { ok: false, message: "Your account was not deleted and no files were removed. Try again." });

    assert.equal((await admin.auth.admin.getUserById(owner.userId)).error, null, "account kept");
    assert.deepEqual(await adminBytes(kept.path), PHOTO);
    assert.deepEqual(await adminBytes(hiddenPathFor(hiddenOne.id, hiddenOne.path)), PHOTO);
    assert.deepEqual(await objectsUnder(owner.userId, "avatars"), [avatar]);
    assert.equal(await mediaRow(kept.id), 1);
    assert.equal(await mediaRow(hiddenOne.id), 1);
    await onlyAnIntent(owner.userId, [kept.id, hiddenOne.id], "after a refused deletion");
    const opened = await v.open(kept.id);
    assert.equal(opened.status, 200, "still served");
    assert.deepEqual(Buffer.from(await opened.arrayBuffer()), PHOTO);
    const own = await owner.client.storage.from("media-private").download(kept.path);
    assert.equal(own.error, null, own.error?.message);

    // Trying again says why, and still removes nothing.
    const again = await (await deletionActions(owner)).deleteAccountAction(idle, form({ confirmation: "DELETE" }));
    assert.match(again.message ?? "", /must be kept.*Nothing was deleted/);
    assert.deepEqual(await adminBytes(kept.path), PHOTO);
  });

  it("TES-3: a partly failed cleanup is retried for that owner only, and repeating it changes nothing", async () => {
    const leaver = await signedInAccount("partial", [], "TES Synthetic Partial");
    const stays = await signedInAccount("stays", [], "TES Synthetic Stays");
    const mine = await publishPhoto(leaver);
    const mineHidden = await publishPhoto(leaver);
    const theirs = await publishPhoto(stays);
    const theirsHidden = await publishPhoto(stays);
    for (const p of [mineHidden, theirsHidden]) assert.equal((await hide(p.id)).ok, true);
    for (const as of [leaver, stays]) {
      const up = await as.client.storage.from("avatars").upload(`${as.userId}/avatar.jpg`, PHOTO, { contentType: "image/jpeg" });
      assert.equal(up.error, null, up.error?.message);
    }
    const others = async (why: string) => {
      assert.deepEqual(await adminBytes(theirs.path), PHOTO, why);
      assert.deepEqual(await adminBytes(hiddenPathFor(theirsHidden.id, theirsHidden.path)), PHOTO, why);
      assert.deepEqual(await objectsUnder(stays.userId, "avatars"), [`${stays.userId}/avatar.jpg`], why);
      assert.equal((await v.open(theirs.id)).status, 200, why);
      assert.equal(await mediaRow(theirsHidden.id), 1, why);
    };

    // The real Auth deletes an account that still owns stored objects; only the
    // hidden original cannot be removed.
    const hiddenPath = hiddenPathFor(mineHidden.id, mineHidden.path);
    const partial = adminWithBucketMethod("remove", (real, ...args) => {
      const paths = args[0] as unknown as string[];
      return paths.some((p) => p.startsWith(`${HIDDEN_PREFIX}/`))
        ? Promise.resolve({ data: null, error: new Error("TES synthetic Storage outage") })
        : real.remove(paths);
    });
    const r = await (await deletionActions(leaver, partial)).deleteAccountAction(idle, form({ confirmation: "DELETE" }));
    assert.equal(r.ok, false);
    assert.equal(r.accountDeleted, true, r.message ?? "");
    assert.match(r.message ?? "", /is recorded for BeachHero moderators/);
    assert.equal((await admin.auth.admin.getUserById(leaver.userId)).error?.code, "user_not_found");
    for (const bucket of ["media-private", "media-public", "avatars"]) {
      assert.deepEqual(await objectsUnder(leaver.userId, bucket), [], `${bucket}: the rest was removed`);
    }
    assert.deepEqual(await adminBytes(hiddenPath), PHOTO, "the failed one is still stored");
    const [record] = await cleanupRecords(leaver.userId);
    assert.deepEqual([...record!.media_ids].sort(), [mine.id, mineHidden.id].sort(), "only this owner's ids");
    await others("after the partial failure");

    const run = async () => {
      const mod = await loadAppModule<{ finishAccountCleanupsAction(): Promise<FormState> }>("@/app/actions/account-cleanup", {
        client: moderator.client,
        userId: moderator.userId,
        roles: ["moderator"],
        admin,
      });
      await cleanupFinishesAll(() => mod.finishAccountCleanupsAction());
    };
    for (const why of ["after the retry", "after a repeat"]) {
      const rearmed = await admin.from("account_storage_cleanups")
        .update({ check_after: new Date(Date.now() - 60_000).toISOString() }).eq("user_id", leaver.userId).select("user_id");
      assert.equal(rearmed.error, null, rearmed.error?.message);
      assert.equal(rearmed.data!.length, 1, "the record is still there");
      await run();
      assert.equal(await adminBytes(hiddenPath), null, why);
      assert.deepEqual(await objectsUnder(`${HIDDEN_PREFIX}/${mineHidden.id}`), [], why);
      await others(why);
    }
  });

  it("TES-3: without a durable record the real Auth is never asked, and the account keeps everything", async () => {
    const owner = await signedInAccount("no-record", [], "TES Synthetic No Record");
    const kept = await publishPhoto(owner);
    const hiddenOne = await publishPhoto(owner);
    assert.equal((await hide(hiddenOne.id)).ok, true);
    const withoutRecord = (prepare: () => Promise<unknown>, replaced = "prepare_account_storage_cleanup") => {
      let asked = 0;
      const base = withDeleteUser(admin, async (id) => { asked += 1; return admin.auth.admin.deleteUser(id); });
      const client = new Proxy(base, {
        get(target, prop) {
          if (prop === "rpc") {
            return (name: string, args: object) =>
              name === replaced ? prepare() : admin.rpc(name, args);
          }
          return Reflect.get(target, prop);
        },
      });
      return { client, asked: () => asked };
    };
    const faults: Array<[string, () => Promise<unknown>]> = [
      ["refused", async () => ({ data: null, error: { message: "TES synthetic refusal" } })],
      ["no reply", async () => { throw new Error("TES synthetic outage"); }],
      ["claimed but not written", async () => ({ data: [kept.id, hiddenOne.id], error: null })],
      // The database's own refusal, from the real function.
      ["unknown account", async () => admin.rpc("prepare_account_storage_cleanup", { p_user_id: crypto.randomUUID() })],
    ];
    for (const [why, prepare] of faults) {
      const { client, asked } = withoutRecord(prepare);
      const r = await (await deletionActions(owner, client)).deleteAccountAction(idle, form({ confirmation: "DELETE" }));
      assert.deepEqual(plain(r), { ok: false, message: "Could not check this account. Nothing was deleted. Try again." }, why);
      assert.equal(asked(), 0, why);
      assert.deepEqual(await cleanupRecords(owner.userId), [], why);
      assert.equal((await admin.auth.admin.getUserById(owner.userId)).error, null, why);
      assert.deepEqual(await adminBytes(kept.path), PHOTO, why);
      assert.deepEqual(await adminBytes(hiddenPathFor(hiddenOne.id, hiddenOne.path)), PHOTO, why);
      assert.equal((await v.open(kept.id)).status, 200, why);
    }
    // Prepared, but the ids registered since could not be read later either.
    for (const fail of [async () => ({ data: null, error: { message: "TES synthetic refusal" } }), async () => { throw new Error("TES synthetic outage"); }]) {
      const { client, asked } = withoutRecord(fail, "account_cleanup_media_ids");
      const r = await (await deletionActions(owner, client)).deleteAccountAction(idle, form({ confirmation: "DELETE" }));
      assert.deepEqual(plain(r), { ok: false, message: "Could not check this account. Nothing was deleted. Try again." });
      assert.equal(asked(), 0);
      await onlyAnIntent(owner.userId, [kept.id, hiddenOne.id], "registered ids unavailable");
      assert.deepEqual(await adminBytes(hiddenPathFor(hiddenOne.id, hiddenOne.path)), PHOTO);
      assert.equal((await v.open(kept.id)).status, 200);
    }
    // Only the service role may prepare a deletion, read an account's ids, list what is due, or (nobody) read the used ids.
    for (const who of [visitor, owner.client, moderator.client]) {
      assert.ok((await who.rpc("prepare_account_storage_cleanup", { p_user_id: owner.userId })).error);
      assert.ok((await who.rpc("account_cleanup_media_ids", { p_user_id: owner.userId })).error);
      assert.ok((await who.rpc("due_account_storage_cleanups")).error);
    }
    for (const who of [visitor, owner.client, moderator.client, admin]) {
      assert.ok((await who.from("used_media_ids").select("media_id")).error);
      assert.ok((await who.from("used_media_ids").delete().eq("media_id", kept.id)).error);
      assert.ok((await who.from("used_media_ids").update({ owner_id: null }).eq("media_id", kept.id)).error);
    }
    await onlyAnIntent(owner.userId, [kept.id, hiddenOne.id], "unchanged by any client");
  });

  it("TES-3: a prepared deletion whose own record is incomplete is finished from the record", async () => {
    const leaver = await signedInAccount("intent", [], "TES Synthetic Intent");
    const hiddenOne = await publishPhoto(leaver);
    assert.equal((await hide(hiddenOne.id)).ok, true);
    const path = hiddenPathFor(hiddenOne.id, hiddenOne.path);
    // The request dies right after the real deletion, and the record is put back
    // to what was prepared, as if the deletion itself had recorded nothing.
    const dying = withDeleteUser(admin, async (id) => {
      await onlyAnIntent(id, [hiddenOne.id], "recorded before Auth is asked");
      const deleted = await admin.auth.admin.deleteUser(id);
      assert.equal(deleted.error, null, deleted.error?.message);
      const back = await admin.from("account_storage_cleanups").update({ deleted_at: null }).eq("user_id", id).select("user_id");
      assert.equal(back.error, null, back.error?.message);
      assert.equal(back.data!.length, 1);
      throw new Error("TES synthetic crash");
    });
    const outage = new Proxy(dying, {
      get(target, prop) {
        if (prop !== "auth") return Reflect.get(target, prop);
        const auth = Reflect.get(target, prop) as { admin: { deleteUser: unknown } };
        return { admin: { deleteUser: auth.admin.deleteUser, getUserById: async () => { throw new Error("TES synthetic outage"); } } };
      },
    });
    const r = await (await deletionActions(leaver, outage)).deleteAccountAction(idle, form({ confirmation: "DELETE" }));
    assert.equal(r.ok, false);
    assert.match(r.message ?? "", /could not confirm whether your account was deleted/);
    assert.deepEqual(await adminBytes(path), PHOTO, "not removed yet");
    assert.equal(await mediaRow(hiddenOne.id), 0);
    assert.ok((await dueCleanups()).includes(leaver.userId));
    const mod = await loadAppModule<{ finishAccountCleanupsAction(): Promise<FormState> }>("@/app/actions/account-cleanup", {
      client: moderator.client,
      userId: moderator.userId,
      roles: ["moderator"],
      admin,
    });
    await cleanupFinishesAll(() => mod.finishAccountCleanupsAction());
    assert.equal(await adminBytes(path), null);
    const [record] = await cleanupRecords(leaver.userId);
    assert.ok(Date.parse(record!.deleted_at) <= Date.now());
    assert.ok(Date.parse(record!.check_after) > Date.now() + 23 * 3_600_000, "one more check past the upload window");
  });

  it("TES-3: media created and hidden after the intent is removed even when the deletion itself records nothing", async () => {
    const bystander = await signedInAccount("late-bystander", [], "TES Synthetic Late Bystander");
    const theirs = await publishPhoto(bystander);
    assert.equal((await hide(theirs.id)).ok, true);
    for (const outageAfterDelete of [false, true]) {
      const why = outageAfterDelete ? "finished by a moderator" : "finished by the action";
      const leaver = await signedInAccount(`late-intent-${outageAfterDelete ? "b" : "a"}`, [], "TES Synthetic Late Intent");
      const first = await publishPhoto(leaver);
      let outage = false;
      let late: { id: string; path: string } | null = null;
      const flaky = adminWithBucketMethod("remove", (real, ...args) =>
        outage
          ? Promise.resolve({ data: null, error: new Error("TES synthetic Storage outage") })
          : real.remove(...(args as unknown as [string[]])));
      const racing = withDeleteUser(flaky, async (id) => {
        await onlyAnIntent(id, [first.id], "prepared before the late upload");
        late = await publishPhoto(leaver);
        assert.equal((await hide(late.id)).ok, true);
        const deleted = await admin.auth.admin.deleteUser(id);
        assert.equal(deleted.error, null, deleted.error?.message);
        // Back to what was prepared, as if the profile trigger had not run.
        const back = await admin.from("account_storage_cleanups")
          .update({ media_ids: [first.id], deleted_at: null }).eq("user_id", id).select("user_id");
        assert.equal(back.error, null, back.error?.message);
        assert.equal(back.data!.length, 1);
        outage = outageAfterDelete;
        return deleted;
      });
      const r = await (await deletionActions(leaver, racing)).deleteAccountAction(idle, form({ confirmation: "DELETE" }));
      assert.ok(late);
      const { id, path } = late as { id: string; path: string };
      const latePath = hiddenPathFor(id, path);
      assert.equal(r.ok, !outageAfterDelete, r.message ?? "");
      assert.equal(await mediaRow(id), 0);
      if (outageAfterDelete) {
        assert.equal(r.accountDeleted, true);
        assert.deepEqual(await adminBytes(latePath), PHOTO, "the late hidden original is still stored");
        assert.ok((await dueCleanups()).includes(leaver.userId));
        const mod = await loadAppModule<{ finishAccountCleanupsAction(): Promise<FormState> }>("@/app/actions/account-cleanup", {
          client: moderator.client,
          userId: moderator.userId,
          roles: ["moderator"],
          admin,
        });
        await cleanupFinishesAll(() => mod.finishAccountCleanupsAction());
      }
      assert.equal(await adminBytes(latePath), null, why);
      assert.deepEqual(await objectsUnder(`${HIDDEN_PREFIX}/${id}`), [], why);
      assert.deepEqual(await objectsUnder(leaver.userId), [], why);
      const [record] = await cleanupRecords(leaver.userId);
      assert.deepEqual([...record!.media_ids].sort(), [first.id, id].sort(), `${why}: durably included`);
      assert.ok(Date.parse(record!.check_after) > Date.now() + 23 * 3_600_000, "one more check past the upload window");
      assert.deepEqual(await adminBytes(hiddenPathFor(theirs.id, theirs.path)), PHOTO, "another account's hidden original is kept");
    }
  });

  it("TES-3: a hidden media id is never used again, so a late or repeated cleanup meets no new owner", async () => {
    const leaver = await signedInAccount("reuse-leaver", [], "TES Synthetic Reuse Leaver");
    const next = await signedInAccount("reuse-next", [], "TES Synthetic Reuse Next");
    const single = await publishPhoto(leaver);
    const inAccount = await publishPhoto(leaver);
    const theirs = await publishPhoto(next);
    for (const p of [single, inAccount, theirs]) assert.equal((await hide(p.id)).ok, true);
    const theirsPath = hiddenPathFor(theirs.id, theirs.path);

    // While it exists, after one upload's deletion, and for its former owner.
    await idIsRefused(single.id, next, "id in use");
    assert.equal((await (await deletionActions(leaver)).deleteHiddenUploadAction(idle, deleteForm(single.id))).ok, true);
    await idIsRefused(single.id, next, "deleted upload");
    await idIsRefused(single.id, leaver, "deleted upload, same owner");

    // A record cannot be handed to another owner, or take over another id.
    for (const patch of [{ photographer_id: leaver.userId }, { id: single.id }]) {
      const moved = await admin.from("media_assets").update(patch).eq("id", theirs.id);
      assert.equal(moved.error?.code, "23514", JSON.stringify(patch));
      const asOwner = await next.client.from("media_assets").update(patch).eq("id", theirs.id).select("id");
      assert.ok(asOwner.error || asOwner.data!.length === 0, JSON.stringify(patch));
    }

    // While the account's cleanup is open (its hidden original cannot be removed yet).
    const partial = adminWithBucketMethod("remove", (real, ...args) => {
      const paths = args[0] as unknown as string[];
      return paths.some((p) => p.startsWith(`${HIDDEN_PREFIX}/`))
        ? Promise.resolve({ data: null, error: new Error("TES synthetic Storage outage") })
        : real.remove(paths);
    });
    const r = await (await deletionActions(leaver, partial)).deleteAccountAction(idle, form({ confirmation: "DELETE" }));
    assert.equal(r.accountDeleted, true, r.message ?? "");
    await idIsRefused(inAccount.id, next, "open cleanup");
    await idIsRefused(single.id, next, "deleted upload of a deleted account");

    // Concurrent retries, then the closing one: only the leaver's file goes.
    const retry = async () => {
      const mod = await loadAppModule<{ finishAccountCleanupsAction(): Promise<FormState> }>("@/app/actions/account-cleanup", {
        client: moderator.client,
        userId: moderator.userId,
        roles: ["moderator"],
        admin,
      });
      return mod.finishAccountCleanupsAction();
    };
    const age = async (hours: number) => {
      const aged = await admin.from("account_storage_cleanups")
        .update({ deleted_at: new Date(Date.now() - hours * 3_600_000).toISOString(), check_after: new Date(Date.now() - 60_000).toISOString() })
        .eq("user_id", leaver.userId).select("user_id");
      assert.equal(aged.error, null, aged.error?.message);
      assert.equal(aged.data!.length, 1);
    };
    for (const hours of [0, 25]) {
      await age(hours);
      const runs = await Promise.all([retry(), retry(), retry()]);
      assert.ok(runs.some((x) => x.ok), JSON.stringify(runs));
      assert.equal(await adminBytes(hiddenPathFor(inAccount.id, inAccount.path)), null);
      assert.deepEqual(await adminBytes(theirsPath), PHOTO, "the other account's hidden original is kept");
      await idIsRefused(inAccount.id, next, `after the retries at ${hours}h`);
    }
    assert.deepEqual(await cleanupRecords(leaver.userId), [], "closed");
    assert.equal(await mediaRow(theirs.id), 1);
  });
});
