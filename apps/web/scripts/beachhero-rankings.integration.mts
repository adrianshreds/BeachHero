/**
 * Authenticated API tests for HERO-18 BeachHero monthly rankings.
 *
 *   npm run test:beachhero-rankings
 *
 * Requires local Supabase with HERO-18 migration applied (CI db reset).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import {
  createAnonClient,
  createServiceClient,
  createSignedInTestUser,
  getBeachBySlug,
} from "./lib/supabase-test.ts";
import {
  assertDenied,
  assertSuccess,
  createClaimsContext,
} from "./lib/identity-claims-fixtures.ts";

describe("BeachHero monthly rankings via authenticated API", () => {
  it("awards idempotent points, hides private fields, freezes archives, and rolls back", async () => {
    const ctx = await createClaimsContext();
    const guest = createAnonClient();
    const otherBeach = await getBeachBySlug(ctx.admin, "trestles");
    const trestlesLocal = "2025-07-12";
    const trestlesDropId = randomUUID();
    const trestlesMediaId = randomUUID();
    const trestlesCandidateId = randomUUID();
    const trestlesSearchId = randomUUID();
    const trestlesPath = `${ctx.photo.userId}/2025/${trestlesMediaId}.jpg`;
    const trestlesBytes = Buffer.from("hero18-trestles-fixture");

    try {
      assertSuccess(
        await ctx.admin
          .from("profiles")
          .update({ display_name: "Hero18 Rank Photo" })
          .eq("id", ctx.photo.userId),
      );

      const dayA = await ctx.candidate({ localDate: "2025-07-10" });
      const dayADup = await ctx.candidate({ localDate: "2025-07-10" });
      const dayB = await ctx.candidate({ localDate: "2025-07-11" });
      const dayBoundary = await ctx.candidate({ localDate: "2025-07-31" });
      const dayNextMonth = await ctx.candidate({ localDate: "2025-08-01" });
      // Second beach: seed drop/media/candidate on trestles before ready provenance locks.
      assertSuccess(
        await ctx.admin.from("surf_drops").insert({
          id: trestlesDropId,
          photographer_id: ctx.photo.userId,
          beach_id: otherBeach.id,
          title: "HERO-18 trestles",
          capture_start_at: `${trestlesLocal}T16:00:00.000Z`,
          capture_end_at: `${trestlesLocal}T18:00:00.000Z`,
          capture_local_date: trestlesLocal,
          status: "ready",
        }),
      );
      assertSuccess(
        await ctx.admin.storage
          .from("media-private")
          .upload(trestlesPath, trestlesBytes, { contentType: "image/jpeg" }),
      );
      assertSuccess(
        await ctx.admin.from("media_assets").insert({
          id: trestlesMediaId,
          photographer_id: ctx.photo.userId,
          beach_id: otherBeach.id,
          surf_drop_id: trestlesDropId,
          media_type: "photo",
          storage_bucket: "media-private",
          storage_path: trestlesPath,
          visibility: "private",
          moderation_status: "pending",
          status: "ready",
          capture_local_date: trestlesLocal,
          declared_byte_size: trestlesBytes.length,
          content_type: "image/jpeg",
        }),
      );
      assertSuccess(
        await ctx.admin.from("footage_search_requests").insert({
          id: trestlesSearchId,
          surfer_id: ctx.surfer.userId,
          beach_id: otherBeach.id,
          source: "self_reported",
          purpose: "media_discovery",
          local_surf_date: trestlesLocal,
          approx_start_at: `${trestlesLocal}T16:00:00.000Z`,
          approx_end_at: `${trestlesLocal}T18:00:00.000Z`,
          consent_at: new Date().toISOString(),
          status: "submitted",
        }),
      );
      assertSuccess(
        await ctx.admin.from("footage_candidates").insert({
          id: trestlesCandidateId,
          surfer_id: ctx.surfer.userId,
          media_asset_id: trestlesMediaId,
          search_request_id: trestlesSearchId,
          match_basis: "manual_test",
          authorization_status: "visible_to_surfer",
          authorized_at: new Date().toISOString(),
        }),
      );

      const claimA = await ctx.request(dayA.candidateId);
      const claimADup = await ctx.request(dayADup.candidateId);
      const claimB = await ctx.request(dayB.candidateId);
      const claimBoundary = await ctx.request(dayBoundary.candidateId);
      const claimNext = await ctx.request(dayNextMonth.candidateId);
      const claimTrestles = await ctx.request(trestlesCandidateId);

      async function approve(claimId: string) {
        assertSuccess(
          await ctx.photo.client.rpc("transition_identity_claim", {
            p_claim_id: claimId,
            p_action: "approve",
            p_note: "Recognized board and leash independently for ranking test.",
            p_verification_method: "recognized_details",
          }),
        );
      }

      // Concurrent retry on the same claim must stay idempotent.
      const [approveOnce, approveRetry] = await Promise.all([
        ctx.photo.client.rpc("transition_identity_claim", {
          p_claim_id: claimA,
          p_action: "approve",
          p_note: "Recognized board and leash independently for ranking test.",
          p_verification_method: "recognized_details",
        }),
        ctx.photo.client.rpc("transition_identity_claim", {
          p_claim_id: claimA,
          p_action: "approve",
          p_note: "Concurrent retry approve must not double-score.",
          p_verification_method: "recognized_details",
        }),
      ]);
      assert.ok(
        approveOnce.error == null || approveRetry.error == null,
        "at least one concurrent approve must succeed",
      );
      assert.equal((await ctx.activePoints("2025-07-10")).length, 1);

      await approve(claimADup); // same day different media → still one point
      await approve(claimB);
      await approve(claimBoundary);
      await approve(claimNext);
      await approve(claimTrestles);

      // Jul 10, Jul 11, Jul 31, Jul 12 trestles = 4 (Aug 1 separate)
      const julyDates = new Set(
        (
          await ctx.admin
            .from("beachhero_connection_ledger")
            .select("capture_local_date, beach_id, status")
            .eq("photographer_id", ctx.photo.userId)
            .eq("status", "active")
            .gte("capture_local_date", "2025-07-01")
            .lt("capture_local_date", "2025-08-01")
        ).data?.map((r) => `${r.capture_local_date}:${r.beach_id}`) ?? [],
      );
      assert.equal(julyDates.size, 4, `expected 4 July connections, got ${[...julyDates]}`);
      assert.equal(
        (await ctx.activePoints("2025-07-10")).length,
        1,
        "duplicate same-day media must not double-score",
      );

      const publicLive = await guest
        .from("beachhero_public_rankings")
        .select(
          "rank, display_name, connection_points, tied_with_previous, sort_key",
        )
        .eq("month_start", "2025-07-01")
        .eq("display_name", "Hero18 Rank Photo")
        .maybeSingle();
      assert.equal(publicLive.error, null, publicLive.error?.message);
      assert.equal(publicLive.data?.connection_points, 4);
      assert.equal(publicLive.data?.rank, 1);

      for (const key of Object.keys(publicLive.data ?? {})) {
        assert.ok(
          !/photographer_id|surfer_id|claim|beach|capture|email|note|gps|lat|lng|closed_by/i.test(
            key,
          ),
          `public ranking leaked field: ${key}`,
        );
      }

      const augustLive = await guest
        .from("beachhero_public_rankings")
        .select("connection_points")
        .eq("month_start", "2025-08-01")
        .eq("display_name", "Hero18 Rank Photo")
        .maybeSingle();
      assert.equal(augustLive.data?.connection_points, 1);

      // Forge attempts must use a photographer WITHOUT moderator (fixture photo
      // is dual-role for HERO-17 self-review negatives). Also assert moderators
      // cannot raw INSERT/UPDATE/DELETE despite former beachhero_ledger_moderator_write.
      const plainPhoto = await createSignedInTestUser({
        label: "hero18-plain-photo",
        roles: ["photographer"],
        displayName: "Hero18 Plain Photo",
      });
      try {
        const forgePlain = await plainPhoto.client
          .from("beachhero_connection_ledger")
          .insert({
            surfer_id: ctx.surfer.userId,
            photographer_id: plainPhoto.userId,
            beach_id: ctx.beach.id,
            capture_local_date: "2025-07-20",
            claim_id: claimA,
            points: 1,
            status: "active",
          });
        assert.ok(forgePlain.error, "photographer must not insert ledger rows");

        const forgeModPhoto = await ctx.photo.client
          .from("beachhero_connection_ledger")
          .insert({
            surfer_id: ctx.surfer.userId,
            photographer_id: ctx.photo.userId,
            beach_id: ctx.beach.id,
            capture_local_date: "2025-07-21",
            claim_id: claimA,
            points: 1,
            status: "active",
          });
        assert.ok(
          forgeModPhoto.error,
          "moderator-photographer must not insert ledger rows",
        );

        const forgeMod = await ctx.moderator.client
          .from("beachhero_connection_ledger")
          .insert({
            surfer_id: ctx.surfer.userId,
            photographer_id: ctx.photo.userId,
            beach_id: ctx.beach.id,
            capture_local_date: "2025-07-22",
            claim_id: claimA,
            points: 1,
            status: "active",
          });
        assert.ok(forgeMod.error, "moderator must not insert ledger rows");

        const updateMod = await ctx.moderator.client
          .from("beachhero_connection_ledger")
          .update({ points: 99 })
          .eq("photographer_id", ctx.photo.userId)
          .eq("status", "active");
        assert.ok(updateMod.error, "moderator must not update ledger rows");
        assert.equal(
          (await ctx.activePoints("2025-07-10"))[0]?.points,
          1,
          "moderator update must not change ledger points",
        );

        const deleteMod = await ctx.moderator.client
          .from("beachhero_connection_ledger")
          .delete()
          .eq("photographer_id", ctx.photo.userId)
          .eq("capture_local_date", "2025-07-10");
        assert.ok(deleteMod.error, "moderator must not delete ledger rows");
        assert.equal(
          (await ctx.activePoints("2025-07-10")).length,
          1,
          "moderator delete must not remove active ledger rows",
        );
      } finally {
        await ctx.admin.auth.admin.deleteUser(plainPhoto.userId);
      }

      const anonLedger = await guest.from("beachhero_connection_ledger").select("*");
      assert.ok(
        anonLedger.error || (anonLedger.data ?? []).length === 0,
        "anon must not read raw ledger detail",
      );

      const otherLedger = await ctx.other.client
        .from("beachhero_connection_ledger")
        .select("id")
        .eq("photographer_id", ctx.photo.userId);
      assert.equal(
        (otherLedger.data ?? []).length,
        0,
        "other user must not read photographer ledger detail",
      );

      const ownPoints = await ctx.photo.client
        .from("beachhero_own_connection_points")
        .select("beach_name, capture_local_date, status, month_start");
      assert.equal(ownPoints.error, null, ownPoints.error?.message);
      assert.ok((ownPoints.data ?? []).length >= 4);
      for (const row of ownPoints.data ?? []) {
        for (const key of Object.keys(row)) {
          assert.ok(
            !/surfer_id|claim_id|photographer_id/i.test(key),
            `own points leaked ${key}`,
          );
        }
      }

      // Dispute rollback then re-approve.
      assertSuccess(
        await ctx.surfer.client.rpc("transition_identity_claim", {
          p_claim_id: claimBoundary,
          p_action: "dispute",
          p_note: "Contesting recognition for ranking rollback test.",
        }),
      );
      assert.equal((await ctx.activePoints("2025-07-31")).length, 0);

      const liveAfterDispute = await guest
        .from("beachhero_public_rankings")
        .select("connection_points")
        .eq("month_start", "2025-07-01")
        .eq("display_name", "Hero18 Rank Photo")
        .maybeSingle();
      assert.equal(liveAfterDispute.data?.connection_points, 3);

      assertSuccess(
        await ctx.moderator.client.rpc("transition_identity_claim", {
          p_claim_id: claimBoundary,
          p_action: "resolve_approved",
          p_note: "Moderator restores independent verification for ranking test.",
          p_verification_method: "recognized_details",
        }),
      );
      assert.equal((await ctx.activePoints("2025-07-31")).length, 1);

      const closed = await ctx.moderator.client.rpc("close_beachhero_month", {
        p_month_start: "2025-07-01",
        p_notes: "integration archive secret note",
      });
      assert.equal(closed.error, null, closed.error?.message);

      const archiveBefore = await guest
        .from("beachhero_public_archives")
        .select("display_name, connection_points, rank, sort_key")
        .eq("month_start", "2025-07-01")
        .eq("display_name", "Hero18 Rank Photo")
        .single();
      assert.equal(archiveBefore.error, null, archiveBefore.error?.message);
      assert.equal(archiveBefore.data?.connection_points, 4);

      assertSuccess(
        await ctx.photo.client.rpc("transition_identity_claim", {
          p_claim_id: claimTrestles,
          p_action: "revoke",
          p_note: "Late revoke after archive for freeze test.",
        }),
      );

      const liveAfterRevoke = await guest
        .from("beachhero_public_rankings")
        .select("connection_points")
        .eq("month_start", "2025-07-01")
        .eq("display_name", "Hero18 Rank Photo")
        .maybeSingle();
      assert.equal(liveAfterRevoke.data?.connection_points, 3);

      const archiveAfter = await guest
        .from("beachhero_public_archives")
        .select("connection_points")
        .eq("month_start", "2025-07-01")
        .eq("display_name", "Hero18 Rank Photo")
        .single();
      assert.equal(archiveAfter.data?.connection_points, 4);

      const winners = await guest
        .from("beachhero_public_winners")
        .select("display_name, month_start, sort_key")
        .eq("month_start", "2025-07-01")
        .order("sort_key");
      assert.equal(winners.data?.[0]?.display_name, "Hero18 Rank Photo");

      // The HERO-17 fixture photographer also holds `moderator`, so use a plain
      // photographer for the non-moderator check, and assert the dual-role
      // photographer-moderator cannot freeze a month they have points in.
      const plainCloser = await createSignedInTestUser({
        label: "hero18-plain-closer",
        roles: ["photographer"],
      });
      try {
        const photoClose = await plainCloser.client.rpc("close_beachhero_month", {
          p_month_start: "2025-08-01",
        });
        assert.ok(photoClose.error, "non-moderators must not close months");
      } finally {
        await ctx.admin.auth.admin.deleteUser(plainCloser.userId);
      }
      const selfClose = await ctx.photo.client.rpc("close_beachhero_month", {
        p_month_start: "2025-08-01",
      });
      assert.ok(
        selfClose.error,
        "a photographer-moderator with points in the month must not close it",
      );
    } finally {
      // Clean archive fixtures for these months so reruns stay isolated.
      for (const month of ["2025-07-01", "2025-08-01"]) {
        await ctx.admin
          .from("beachhero_month_archive_entries")
          .delete()
          .eq("month_start", month);
        await ctx.admin
          .from("beachhero_month_closures")
          .delete()
          .eq("month_start", month);
      }
      // Manual trestles fixtures are outside createClaimsContext tracking.
      await ctx.admin
        .from("beachhero_connection_ledger")
        .delete()
        .eq("beach_id", otherBeach.id)
        .eq("photographer_id", ctx.photo.userId);
      await ctx.admin
        .from("identity_claims")
        .delete()
        .eq("media_asset_id", trestlesMediaId);
      await ctx.admin.from("footage_candidates").delete().eq("id", trestlesCandidateId);
      await ctx.admin.from("media_assets").delete().eq("id", trestlesMediaId);
      await ctx.admin.storage.from("media-private").remove([trestlesPath]);
      await ctx.admin.from("surf_drops").delete().eq("id", trestlesDropId);
      await ctx.admin.from("footage_search_requests").delete().eq("id", trestlesSearchId);
      await ctx.cleanup();
    }
  });

  it("blocks anon and ordinary users from closure secrets and internal RPCs", async () => {
    const photo = await createSignedInTestUser({
      label: "hero18-privacy-photo",
      roles: ["photographer"],
      displayName: "Privacy Photo",
    });
    const moderator = await createSignedInTestUser({
      label: "hero18-privacy-mod",
      roles: ["moderator"],
      displayName: "Privacy Mod",
    });
    const guest = createAnonClient();
    const admin = createServiceClient();

    try {
      // Seed one July point via service ledger is not allowed without claim FK;
      // close an empty past month for privacy column checks.
      assertSuccess(
        await moderator.client.rpc("close_beachhero_month", {
          p_month_start: "2025-02-01",
          p_notes: "secret moderator note",
        }),
      );

      assertDenied(
        await guest
          .from("beachhero_month_closures")
          .select("closed_by, notes")
          .eq("month_start", "2025-02-01"),
        "anon closed_by/notes",
      );

      assertDenied(
        await photo.client
          .from("beachhero_month_closures")
          .select("closed_by, notes")
          .eq("month_start", "2025-02-01"),
        "ordinary closed_by/notes",
      );

      const anonSafe = await guest
        .from("beachhero_public_month_closures")
        .select("month_start, closed_at")
        .eq("month_start", "2025-02-01")
        .single();
      assert.equal(anonSafe.error, null, anonSafe.error?.message);
      assert.ok(anonSafe.data?.closed_at);
      for (const key of Object.keys(anonSafe.data ?? {})) {
        assert.ok(!/closed_by|notes/i.test(key), `safe view leaked ${key}`);
      }

      const internalRpc = await photo.client.rpc("beachhero_ranked_standings", {
        p_month_start: "2025-02-01",
      });
      assert.ok(
        internalRpc.error,
        "ordinary clients must not execute beachhero_ranked_standings",
      );

      const future = await moderator.client.rpc("close_beachhero_month", {
        p_month_start: "2099-01-01",
      });
      assert.ok(future.error, "cannot archive a month before it has ended");
    } finally {
      await admin
        .from("beachhero_month_archive_entries")
        .delete()
        .eq("month_start", "2025-02-01");
      await admin
        .from("beachhero_month_closures")
        .delete()
        .eq("month_start", "2025-02-01");
      await admin.auth.admin.deleteUser(photo.userId);
      await admin.auth.admin.deleteUser(moderator.userId);
    }
  });
});
