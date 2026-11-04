/**
 * HERO-19 Part B1: abuse rate limits, pilot 18+ gate, search retention.
 *
 *   npm run test:abuse-limits
 *
 * Service-role inserts into resource tables are exempt from limit checks and do
 * not create rate_limit_events. Seed N-1 via rate_limit_events, then insert as
 * the authenticated client to trip at N+1.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import {
  createSignedInTestUser,
  createServiceClient,
  getBeachBySlug,
} from "./lib/supabase-test.ts";

async function seedRateLimitEvents(
  admin: ReturnType<typeof createServiceClient>,
  actorId: string,
  category:
    | "media_upload_reservations"
    | "moderation_reports"
    | "footage_search_requests",
  count: number,
): Promise<void> {
  if (count <= 0) return;
  const rows = Array.from({ length: count }, () => ({
    actor_id: actorId,
    category,
  }));
  for (let i = 0; i < rows.length; i += 100) {
    const seeded = await admin
      .from("rate_limit_events")
      .insert(rows.slice(i, i + 100));
    assert.equal(seeded.error, null, seeded.error?.message);
  }
}

describe("HERO-19 abuse limits + adult gate + retention", () => {
  it("enforces adult gate, rate limits, and search retention", async () => {
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");

    const photo = await createSignedInTestUser({
      label: "hero19b-photo",
      roles: ["photographer"],
    });
    const surfer = await createSignedInTestUser({
      label: "hero19b-surfer",
      roles: ["surfer"],
    });
    const unconfirmed = await createSignedInTestUser({
      label: "hero19b-unconfirmed",
      roles: ["surfer", "photographer"],
      confirmAdult: false,
    });

    const deniedMedia = await unconfirmed.client.from("media_assets").insert({
      photographer_id: unconfirmed.userId,
      beach_id: beach.id,
      media_type: "photo",
      storage_bucket: "media-private",
      storage_path: `${unconfirmed.userId}/deny.jpg`,
      visibility: "private",
      moderation_status: "pending",
      status: "uploading",
      capture_local_date: "2026-06-01",
      declared_byte_size: 12,
      content_type: "image/jpeg",
    });
    assert.ok(deniedMedia.error, "unconfirmed must not reserve media");
    assert.match(
      deniedMedia.error!.message,
      /BH_ADULT_REQUIRED:pilot_18_plus/,
    );

    const deniedSearch = await unconfirmed.client
      .from("footage_search_requests")
      .insert({
        surfer_id: unconfirmed.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: "2026-06-01",
        approx_start_at: "2026-06-01T15:00:00Z",
        approx_end_at: "2026-06-01T17:00:00Z",
        consent_at: new Date().toISOString(),
        status: "submitted",
      });
    assert.ok(deniedSearch.error, "unconfirmed must not create searches");
    assert.match(
      deniedSearch.error!.message,
      /BH_ADULT_REQUIRED:pilot_18_plus/,
    );

    const deniedReport = await unconfirmed.client.from("moderation_reports").insert({
      reporter_id: unconfirmed.userId,
      target_table: "media_assets",
      target_id: randomUUID(),
      reason: "spam",
      status: "open",
    });
    assert.ok(deniedReport.error, "unconfirmed must not create reports");
    assert.match(
      deniedReport.error!.message,
      /BH_ADULT_REQUIRED:pilot_18_plus/,
    );

    const selfSet = await unconfirmed.client
      .from("profiles")
      .update({ adult_confirmed_at: "2020-01-01T00:00:00Z" })
      .eq("id", unconfirmed.userId)
      .select("id");
    assert.ok(
      selfSet.error || (selfSet.data?.length ?? 0) === 0,
      "client must not set adult_confirmed_at",
    );

    const deniedDirect = await unconfirmed.client.rpc("confirm_pilot_adult", {
      p_user_id: unconfirmed.userId,
      p_confirm: true,
    });
    assert.ok(
      deniedDirect.error,
      "authenticated must not execute confirm_pilot_adult",
    );
    assert.match(
      deniedDirect.error!.message,
      /permission denied|not authorized|42501/i,
    );

    const deniedFalse = await admin.rpc("confirm_pilot_adult", {
      p_user_id: unconfirmed.userId,
      p_confirm: false,
    });
    assert.ok(deniedFalse.error, "confirm_pilot_adult(false) must be rejected");
    assert.match(
      deniedFalse.error!.message,
      /BH_ADULT_REQUIRED:explicit_confirmation_required/,
    );

    const stillBlocked = await unconfirmed.client
      .from("profiles")
      .update({ adult_confirmed_at: new Date().toISOString() })
      .eq("id", unconfirmed.userId)
      .select("id");
    assert.ok(
      stillBlocked.error || (stillBlocked.data?.length ?? 0) === 0,
      "raw adult_confirmed_at update must still be rejected",
    );

    const confirmed = await admin.rpc("confirm_pilot_adult", {
      p_user_id: unconfirmed.userId,
      p_confirm: true,
    });
    assert.equal(confirmed.error, null, confirmed.error?.message);

    const okSearch = await unconfirmed.client
      .from("footage_search_requests")
      .insert({
        surfer_id: unconfirmed.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: "2026-06-01",
        approx_start_at: "2026-06-01T15:00:00Z",
        approx_end_at: "2026-06-01T17:00:00Z",
        consent_at: new Date().toISOString(),
        status: "submitted",
      })
      .select("id")
      .single();
    assert.equal(okSearch.error, null, okSearch.error?.message);

    const reportLimit = 10;
    await seedRateLimitEvents(
      admin,
      surfer.userId,
      "moderation_reports",
      reportLimit - 1,
    );
    const reportN = await surfer.client.from("moderation_reports").insert({
      reporter_id: surfer.userId,
      target_table: "media_assets",
      target_id: randomUUID(),
      reason: "spam",
      status: "open",
    });
    assert.equal(reportN.error, null, reportN.error?.message);
    const reportOverflow = await surfer.client.from("moderation_reports").insert({
      reporter_id: surfer.userId,
      target_table: "media_assets",
      target_id: randomUUID(),
      reason: "spam",
      status: "open",
    });
    assert.ok(reportOverflow.error, "direct client insert must not bypass report limit");
    assert.match(
      reportOverflow.error!.message,
      /BH_RATE_LIMIT:moderation_reports/,
    );

    const searchLimit = 20;
    await seedRateLimitEvents(
      admin,
      surfer.userId,
      "footage_search_requests",
      searchLimit - 1,
    );
    const searchN = await surfer.client.from("footage_search_requests").insert({
      surfer_id: surfer.userId,
      beach_id: beach.id,
      source: "self_reported",
      purpose: "media_discovery",
      local_surf_date: "2026-06-03",
      approx_start_at: "2026-06-03T15:00:00Z",
      approx_end_at: "2026-06-03T17:00:00Z",
      consent_at: new Date().toISOString(),
      status: "submitted",
    });
    assert.equal(searchN.error, null, searchN.error?.message);
    const searchOverflow = await surfer.client
      .from("footage_search_requests")
      .insert({
        surfer_id: surfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: "2026-06-04",
        approx_start_at: "2026-06-04T15:00:00Z",
        approx_end_at: "2026-06-04T17:00:00Z",
        consent_at: new Date().toISOString(),
        status: "submitted",
      });
    assert.ok(searchOverflow.error, "client must not bypass search limit");
    assert.match(
      searchOverflow.error!.message,
      /BH_RATE_LIMIT:footage_search_requests/,
    );

    const mediaLimit = 200;
    await seedRateLimitEvents(
      admin,
      photo.userId,
      "media_upload_reservations",
      mediaLimit - 1,
    );
    const mediaN = await photo.client
      .from("media_assets")
      .insert({
        photographer_id: photo.userId,
        beach_id: beach.id,
        media_type: "photo",
        storage_bucket: "media-private",
        storage_path: `${photo.userId}/n-${randomUUID()}.jpg`,
        visibility: "private",
        moderation_status: "pending",
        status: "uploading",
        capture_local_date: "2026-06-01",
        declared_byte_size: 8,
        content_type: "image/jpeg",
      })
      .select("id")
      .single();
    assert.equal(mediaN.error, null, mediaN.error?.message);

    const mediaOverflow = await photo.client.from("media_assets").insert({
      photographer_id: photo.userId,
      beach_id: beach.id,
      media_type: "photo",
      storage_bucket: "media-private",
      storage_path: `${photo.userId}/overflow-${randomUUID()}.jpg`,
      visibility: "private",
      moderation_status: "pending",
      status: "uploading",
      capture_local_date: "2026-06-01",
      declared_byte_size: 8,
      content_type: "image/jpeg",
    });
    assert.ok(mediaOverflow.error, "client must not bypass media upload limit");
    assert.match(
      mediaOverflow.error!.message,
      /BH_RATE_LIMIT:media_upload_reservations/,
    );

    // Reserve/delete/retry must still be limited (accounting is independent of rows).
    const deleted = await photo.client
      .from("media_assets")
      .delete()
      .eq("id", mediaN.data!.id);
    assert.equal(deleted.error, null, deleted.error?.message);
    const afterDelete = await photo.client.from("media_assets").insert({
      photographer_id: photo.userId,
      beach_id: beach.id,
      media_type: "photo",
      storage_bucket: "media-private",
      storage_path: `${photo.userId}/after-delete-${randomUUID()}.jpg`,
      visibility: "private",
      moderation_status: "pending",
      status: "uploading",
      capture_local_date: "2026-06-01",
      declared_byte_size: 8,
      content_type: "image/jpeg",
    });
    assert.ok(afterDelete.error, "reserve/delete/retry must not bypass media limit");
    assert.match(
      afterDelete.error!.message,
      /BH_RATE_LIMIT:media_upload_reservations/,
    );

    // Concurrent authenticated requests at the boundary: at most one more success.
    const racePhoto = await createSignedInTestUser({
      label: "hero19b-race",
      roles: ["photographer"],
    });
    await seedRateLimitEvents(
      admin,
      racePhoto.userId,
      "media_upload_reservations",
      mediaLimit - 1,
    );
    const raceResults = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        racePhoto.client.from("media_assets").insert({
          photographer_id: racePhoto.userId,
          beach_id: beach.id,
          media_type: "photo",
          storage_bucket: "media-private",
          storage_path: `${racePhoto.userId}/race-${i}-${randomUUID()}.jpg`,
          visibility: "private",
          moderation_status: "pending",
          status: "uploading",
          capture_local_date: "2026-06-01",
          declared_byte_size: 8,
          content_type: "image/jpeg",
        }),
      ),
    );
    const raceOk = raceResults.filter((r) => !r.error).length;
    const raceLimited = raceResults.filter((r) =>
      /BH_RATE_LIMIT:media_upload_reservations/.test(r.error?.message ?? ""),
    ).length;
    assert.equal(raceOk, 1, `concurrent boundary must allow at most 1 success, got ${raceOk}`);
    assert.equal(
      raceLimited,
      raceResults.length - raceOk,
      "remaining concurrent inserts must rate-limit",
    );

    const retentionSurfer = await createSignedInTestUser({
      label: "hero19b-retention",
      roles: ["surfer"],
    });
    const retentionInsert = await admin
      .from("footage_search_requests")
      .insert({
        surfer_id: retentionSurfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: "2026-07-01",
        approx_start_at: "2026-07-01T15:00:00Z",
        approx_end_at: "2026-07-01T17:00:00Z",
        consent_at: new Date().toISOString(),
        status: "submitted",
      })
      .select("id")
      .single();
    assert.equal(retentionInsert.error, null, retentionInsert.error?.message);
    const retentionId = retentionInsert.data!.id;

    const cancel = await retentionSurfer.client
      .from("footage_search_requests")
      .update({ status: "cancelled" })
      .eq("id", retentionId)
      .eq("surfer_id", retentionSurfer.userId)
      .select("id, status")
      .maybeSingle();
    assert.equal(cancel.error, null, cancel.error?.message);
    assert.equal(cancel.data?.status, "cancelled");

    // AFTER trigger tombstones in a follow-up update; re-read for stripped fields.
    const tombstoned = await retentionSurfer.client
      .from("footage_search_requests")
      .select(
        "beach_id, approx_start_at, local_surf_date, consent_at, tombstoned_at, status",
      )
      .eq("id", retentionId)
      .single();
    assert.equal(tombstoned.error, null, tombstoned.error?.message);
    assert.ok(tombstoned.data?.tombstoned_at, "cancel must tombstone immediately");
    assert.equal(tombstoned.data?.beach_id, null);
    assert.equal(tombstoned.data?.approx_start_at, null);
    assert.equal(tombstoned.data?.local_surf_date, null);
    assert.equal(tombstoned.data?.consent_at, null);

    const restore = await retentionSurfer.client
      .from("footage_search_requests")
      .update({
        tombstoned_at: null,
        beach_id: beach.id,
        local_surf_date: "2026-07-01",
        approx_start_at: "2026-07-01T15:00:00Z",
        approx_end_at: "2026-07-01T17:00:00Z",
        consent_at: new Date().toISOString(),
        status: "submitted",
      })
      .eq("id", retentionId)
      .select("id");
    assert.ok(
      restore.error || (restore.data?.length ?? 0) === 0,
      "authenticated must not restore a tombstone",
    );

    const rematch = await admin.rpc("match_footage_search_request", {
      p_search_request_id: retentionId,
      p_limit: 10,
    });
    assert.equal(rematch.error, null, rematch.error?.message);
    assert.equal(rematch.data?.ok, false);
    assert.ok(
      rematch.data?.reason === "request_tombstoned" ||
        rematch.data?.reason === "request_not_matchable",
    );
    assert.equal(rematch.data?.inserted ?? 0, 0);

    const cancelledInsert = await retentionSurfer.client
      .from("footage_search_requests")
      .insert({
        surfer_id: retentionSurfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: "2026-07-02",
        approx_start_at: "2026-07-02T15:00:00Z",
        approx_end_at: "2026-07-02T17:00:00Z",
        consent_at: new Date().toISOString(),
        status: "cancelled",
      })
      .select(
        "id, beach_id, consent_at, approx_start_at, tombstoned_at, status",
      )
      .single();
    assert.equal(cancelledInsert.error, null, cancelledInsert.error?.message);
    assert.equal(cancelledInsert.data?.status, "cancelled");
    assert.ok(cancelledInsert.data?.tombstoned_at, "cancelled insert must tombstone");
    assert.equal(cancelledInsert.data?.beach_id, null);
    assert.equal(cancelledInsert.data?.consent_at, null);
    assert.equal(cancelledInsert.data?.approx_start_at, null);

    const agedId = randomUUID();
    const aged = await admin.from("footage_search_requests").insert({
      id: agedId,
      surfer_id: retentionSurfer.userId,
      beach_id: beach.id,
      source: "self_reported",
      purpose: "media_discovery",
      local_surf_date: "2026-01-01",
      approx_start_at: "2026-01-01T15:00:00Z",
      approx_end_at: "2026-01-01T17:00:00Z",
      consent_at: new Date().toISOString(),
      status: "completed",
      created_at: new Date(Date.now() - 91 * 24 * 60 * 60 * 1000).toISOString(),
    });
    assert.equal(aged.error, null, aged.error?.message);

    const purge1 = await admin.rpc("purge_footage_search_retention", {
      p_as_of: new Date().toISOString(),
    });
    assert.equal(purge1.error, null, purge1.error?.message);
    assert.equal(purge1.data?.ok, true);

    const after = await admin
      .from("footage_search_requests")
      .select("beach_id, approx_start_at, tombstoned_at")
      .eq("id", agedId)
      .single();
    assert.ok(after.data?.tombstoned_at);
    assert.equal(after.data?.beach_id, null);
    assert.equal(after.data?.approx_start_at, null);

    const purge2 = await admin.rpc("purge_footage_search_retention", {
      p_as_of: new Date().toISOString(),
    });
    assert.equal(purge2.error, null, purge2.error?.message);
    assert.equal(purge2.data?.searches_tombstoned, 0);

    const clientPurge = await surfer.client.rpc("purge_footage_search_retention", {
      p_as_of: new Date().toISOString(),
    });
    assert.ok(clientPurge.error, "authenticated must not purge retention");
  });
});
