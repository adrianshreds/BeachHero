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
 *        empty results and wrong dates/beaches stay empty.
 *
 * Production modules are loaded unmodified (types stripped) with only the
 * Next.js cookie/session wrappers replaced by real Supabase clients: the
 * photographer's signed-in client, a real anonymous client, and the local
 * service-role client where production code uses it server-side.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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

type GalleryItem = { id: string; beachSlug: string; mediaType: string; captureLocalDate: string; publicUrl: string; photographerDisplayName: string };
type GalleryLib = {
  listPublicGalleryForBeach(slug: string, o?: { captureLocalDate?: string }): Promise<{ ok: boolean; items: GalleryItem[]; message?: string }>;
  getPublicGalleryItem(id: string): Promise<{ ok: true; item: GalleryItem } | { ok: false; message: string }>;
};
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

  async function publications(mediaId: string) {
    const { data, error } = await admin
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
    assert.deepEqual(wrongDate.items, []);

    const wrongBeach = await v.gallery.listPublicGalleryForBeach(OTHER_BEACH, { captureLocalDate: DATE });
    assert.equal(wrongBeach.ok, true);
    assert.deepEqual(wrongBeach.items, []);

    for (const bad of ["2026-02-30", "20-11-2026", "2026-11-20T00:00"]) {
      const r = await v.gallery.listPublicGalleryForBeach(BEACH, { captureLocalDate: bad });
      assert.equal(r.ok, false, `${bad} is refused`);
      assert.deepEqual(r.items, []);
    }

    const missing = await v.gallery.getPublicGalleryItem(randomUUID());
    assert.equal(missing.ok, false);
    assert.equal((await v.open(randomUUID())).status, 404);
    assert.equal((await v.open("not-a-media-id")).status, 400);
  });
});
