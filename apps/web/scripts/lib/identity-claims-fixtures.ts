/** Local-only fixtures shared by HERO-17 API and HTTP security checks. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createServiceClient,
  createSignedInTestUser,
  getBeachBySlug,
} from "./supabase-test.ts";

export function assertSuccess(result: { error: { message: string } | null }) {
  assert.equal(result.error, null, result.error?.message);
}

export function assertDenied(
  result: { error: { message: string } | null; data: unknown },
  label: string,
) {
  assert.ok(result.error, `${label} must fail; returned ${JSON.stringify(result.data)}`);
}

export async function createClaimsContext() {
  const admin = createServiceClient();
  // Giving both participants moderator access makes these explicit self-review
  // regressions, rather than merely checking whether a role is missing.
  const surfer = await createSignedInTestUser({ label: "hero17-surfer", roles: ["surfer", "photographer", "moderator"] });
  const photo = await createSignedInTestUser({ label: "hero17-photo", roles: ["photographer", "moderator"] });
  const other = await createSignedInTestUser({ label: "hero17-other", roles: ["surfer", "photographer"] });
  const moderator = await createSignedInTestUser({ label: "hero17-mod", roles: ["moderator"] });
  const beach = await getBeachBySlug(admin, "rincon");
  const userIds = [surfer.userId, photo.userId, other.userId, moderator.userId];
  assertSuccess(await admin.from("profiles").update({ matching_opt_in: true }).in("id", userIds));
  const mediaIds: string[] = [];
  const candidateIds: string[] = [];
  const searchIds: string[] = [];
  const dropIds: string[] = [];
  const paths: string[] = [];
  let sequence = 0;

  async function candidate(options: {
    authorization?: "pending_auth" | "visible_to_surfer" | "withdrawn";
    consent?: boolean;
    surferId?: string;
    photographerId?: string;
    beachId?: string;
    mediaStatus?: "ready" | "uploading";
    localDate?: string;
    authorizedAt?: string | null;
  } = {}) {
    const surferId = options.surferId ?? surfer.userId;
    const photographerId = options.photographerId ?? photo.userId;
    const beachId = options.beachId ?? beach.id;
    // Concurrent sibling trials create many fixtures; use ordinal calendar days
    // instead of a single month so dates never overflow (2028-06-31, etc.).
    const localDate = options.localDate ?? new Date(Date.UTC(2028, 0, ++sequence)).toISOString().slice(0, 10);
    const start = `${localDate}T16:00:00.000Z`;
    const end = `${localDate}T18:00:00.000Z`;
    const dropId = randomUUID();
    const mediaId = randomUUID();
    const candidateId = randomUUID();
    const searchId = randomUUID();
    const path = `${photographerId}/2028/${mediaId}.jpg`;
    const bytes = Buffer.from("hero17-private-fixture-image");
    assertSuccess(await admin.from("surf_drops").insert({
      id: dropId, photographer_id: photographerId, beach_id: beachId,
      title: "HERO-17 test capture", capture_start_at: start, capture_end_at: end,
      capture_local_date: localDate, status: "ready",
    }));
    dropIds.push(dropId);
    assertSuccess(await admin.storage.from("media-private").upload(path, bytes, { contentType: "image/jpeg" }));
    paths.push(path);
    assertSuccess(await admin.from("media_assets").insert({
      id: mediaId, photographer_id: photographerId, beach_id: beachId,
      surf_drop_id: dropId, media_type: "photo", storage_bucket: "media-private",
      storage_path: path, visibility: "private", moderation_status: "pending",
      status: options.mediaStatus ?? "ready", capture_local_date: localDate,
      declared_byte_size: bytes.length, content_type: "image/jpeg",
    }));
    mediaIds.push(mediaId);
    // consent_at is NOT NULL; model withdrawn discovery consent as a cancelled request.
    assertSuccess(await admin.from("footage_search_requests").insert({
      id: searchId, surfer_id: surferId, beach_id: beachId,
      source: "self_reported", purpose: "media_discovery", local_surf_date: localDate,
      approx_start_at: start, approx_end_at: end,
      consent_at: new Date().toISOString(),
      status: options.consent === false ? "cancelled" : "submitted",
    }));
    searchIds.push(searchId);
    assertSuccess(await admin.from("footage_candidates").insert({
      id: candidateId, surfer_id: surferId, media_asset_id: mediaId,
      search_request_id: searchId, match_basis: "manual_test",
      authorization_status: options.authorization ?? "visible_to_surfer",
      authorized_at: options.authorizedAt === undefined ? new Date().toISOString() : options.authorizedAt,
    }));
    candidateIds.push(candidateId);
    return { candidateId, mediaId, searchId, dropId, localDate, path, bytes, beachId };
  }

  async function request(candidateId: string) {
    const result = await surfer.client.rpc("request_identity_claim", {
      p_candidate_id: candidateId, p_surfer_message: "Blue board and red leash; please verify independently.",
    });
    assertSuccess(result);
    assert.equal(typeof result.data, "string");
    return result.data as string;
  }

  async function activePoints(localDate?: string) {
    let query = admin.from("beachhero_connection_ledger")
      .select("id, claim_id, points").eq("surfer_id", surfer.userId)
      .eq("photographer_id", photo.userId).eq("status", "active");
    if (localDate) query = query.eq("capture_local_date", localDate);
    const result = await query;
    assertSuccess(result);
    return result.data ?? [];
  }

  async function claim(claimId: string) {
    const result = await admin.from("identity_claims").select("*").eq("id", claimId).single();
    assertSuccess(result);
    return result.data!;
  }

  async function cleanup() {
    // Delete only this context's fixtures. Never reset or touch hosted state.
    assertSuccess(await admin.from("beachhero_connection_ledger").delete().in("surfer_id", userIds));
    assertSuccess(await admin.from("identity_claims").delete().in("surfer_id", userIds));
    if (candidateIds.length) assertSuccess(await admin.from("footage_candidates").delete().in("id", candidateIds));
    if (mediaIds.length) assertSuccess(await admin.from("media_assets").delete().in("id", mediaIds));
    if (paths.length) assertSuccess(await admin.storage.from("media-private").remove(paths));
    if (dropIds.length) assertSuccess(await admin.from("surf_drops").delete().in("id", dropIds));
    if (searchIds.length) assertSuccess(await admin.from("footage_search_requests").delete().in("id", searchIds));
    for (const id of userIds) assertSuccess(await admin.auth.admin.deleteUser(id));
  }

  return { admin, surfer, photo, other, moderator, beach, candidate, request, activePoints, claim, cleanup };
}

export type ClaimsContext = Awaited<ReturnType<typeof createClaimsContext>>;
