/**
 * Authenticated API tests for HERO-18 BeachHero monthly rankings.
 *
 *   npm run test:beachhero-rankings
 *
 * Requires local Supabase with HERO-18 migration applied (CI db reset).
 *
 * Uses reserved past fixture months (2019-03 / 2019-04 / 2019-05) so archive
 * cleanup cannot collide with real closures. Before closing a month, the suite
 * fails if a closure already exists; cleanup deletes only months this run closed.
 */
import assert from "node:assert/strict";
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

/** Reserved past months — unlikely to hold pre-existing production archives. */
const MONTH_MAR = "2019-03-01";
const MONTH_APR = "2019-04-01";
const MONTH_MAY = "2019-05-01";
const DAY_A = "2019-03-10";
const DAY_B = "2019-03-11";
const DAY_BOUNDARY = "2019-03-31";
const DAY_NEXT_MONTH = "2019-04-01";

async function assertMonthAvailableForClose(
  admin: ReturnType<typeof createServiceClient>,
  monthStart: string,
) {
  const existing = await admin
    .from("beachhero_month_closures")
    .select("month_start")
    .eq("month_start", monthStart)
    .maybeSingle();
  assert.equal(existing.error, null, existing.error?.message);
  if (existing.data) {
    assert.fail(
      `BeachHero month ${monthStart} already has a closure; refusing to overwrite pre-existing archive data. Pick another reserved fixture month.`,
    );
  }
}

async function deleteClosuresForMonths(
  admin: ReturnType<typeof createServiceClient>,
  months: string[],
) {
  for (const month of months) {
    await admin
      .from("beachhero_month_archive_entries")
      .delete()
      .eq("month_start", month);
    await admin.from("beachhero_month_closures").delete().eq("month_start", month);
  }
}

describe("BeachHero monthly rankings via authenticated API", () => {
  it("awards idempotent points, hides private fields, freezes archives, and rolls back", async () => {
    const ctx = await createClaimsContext();
    const guest = createAnonClient();
    const otherBeach = await getBeachBySlug(ctx.admin, "trestles");
    const closedMonths: string[] = [];

    try {
      assertSuccess(
        await ctx.admin
          .from("profiles")
          .update({ display_name: "Hero18 Rank Photo" })
          .eq("id", ctx.photo.userId),
      );
      assertSuccess(
        await ctx.admin
          .from("profiles")
          .update({ display_name: "Hero18 Rank Other Photo" })
          .eq("id", ctx.other.userId),
      );

      // Base day + same-day duplicate media (suppression).
      const dayA = await ctx.candidate({ localDate: DAY_A });
      const dayADup = await ctx.candidate({ localDate: DAY_A });
      // (a) same photographer/date/beach, second surfer → independent point.
      const dayASurfer2 = await ctx.candidate({
        localDate: DAY_A,
        surferId: ctx.other.userId,
      });
      const dayASurfer2Dup = await ctx.candidate({
        localDate: DAY_A,
        surferId: ctx.other.userId,
      });
      // (c) same surfer/photographer/date, second beach → independent point.
      const dayABeach2 = await ctx.candidate({
        localDate: DAY_A,
        beachId: otherBeach.id,
      });
      const dayABeach2Dup = await ctx.candidate({
        localDate: DAY_A,
        beachId: otherBeach.id,
      });
      // (b) same surfer/date/beach, second photographer → independent point each.
      const dayAPhoto2 = await ctx.candidate({
        localDate: DAY_A,
        photographerId: ctx.other.userId,
      });
      const dayAPhoto2Dup = await ctx.candidate({
        localDate: DAY_A,
        photographerId: ctx.other.userId,
      });
      const dayB = await ctx.candidate({ localDate: DAY_B });
      const dayBoundary = await ctx.candidate({ localDate: DAY_BOUNDARY });
      const dayNextMonth = await ctx.candidate({ localDate: DAY_NEXT_MONTH });

      const claimA = await ctx.request(dayA.candidateId);
      const claimADup = await ctx.request(dayADup.candidateId);
      const claimASurfer2Result = await ctx.other.client.rpc(
        "request_identity_claim",
        {
          p_candidate_id: dayASurfer2.candidateId,
          p_surfer_message:
            "Second surfer same day; please verify independently for ranking dim a.",
        },
      );
      assertSuccess(claimASurfer2Result);
      const claimASurfer2 = claimASurfer2Result.data as string;
      const claimASurfer2DupResult = await ctx.other.client.rpc(
        "request_identity_claim",
        {
          p_candidate_id: dayASurfer2Dup.candidateId,
          p_surfer_message:
            "Duplicate second-surfer media must not double-score dim a.",
        },
      );
      assertSuccess(claimASurfer2DupResult);
      const claimASurfer2Dup = claimASurfer2DupResult.data as string;
      const claimABeach2 = await ctx.request(dayABeach2.candidateId);
      const claimABeach2Dup = await ctx.request(dayABeach2Dup.candidateId);
      const claimAPhoto2 = await ctx.request(dayAPhoto2.candidateId);
      const claimAPhoto2Dup = await ctx.request(dayAPhoto2Dup.candidateId);
      const claimB = await ctx.request(dayB.candidateId);
      const claimBoundary = await ctx.request(dayBoundary.candidateId);
      const claimNext = await ctx.request(dayNextMonth.candidateId);

      async function approve(
        claimId: string,
        client: typeof ctx.photo.client = ctx.photo.client,
        note = "Recognized board and leash independently for ranking test.",
      ) {
        assertSuccess(
          await client.rpc("transition_identity_claim", {
            p_claim_id: claimId,
            p_action: "approve",
            p_note: note,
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
      assert.equal((await ctx.activePoints(DAY_A)).length, 1);

      await approve(claimADup); // same day different media → still one point
      await approve(claimASurfer2);
      await approve(claimASurfer2Dup); // (a) duplicate suppression
      await approve(claimABeach2);
      await approve(claimABeach2Dup); // (c) duplicate suppression
      await approve(claimAPhoto2, ctx.other.client, "Second photographer dim b.");
      await approve(
        claimAPhoto2Dup,
        ctx.other.client,
        "Duplicate second-photographer media must not double-score dim b.",
      );
      await approve(claimB);
      await approve(claimBoundary);
      await approve(claimNext);

      async function activeLedgerCount(filters: {
        photographerId: string;
        surferId: string;
        beachId: string;
        localDate: string;
      }) {
        const result = await ctx.admin
          .from("beachhero_connection_ledger")
          .select("id")
          .eq("photographer_id", filters.photographerId)
          .eq("surfer_id", filters.surferId)
          .eq("beach_id", filters.beachId)
          .eq("capture_local_date", filters.localDate)
          .eq("status", "active");
        assert.equal(result.error, null, result.error?.message);
        return (result.data ?? []).length;
      }

      assert.equal(
        await activeLedgerCount({
          photographerId: ctx.photo.userId,
          surferId: ctx.surfer.userId,
          beachId: ctx.beach.id,
          localDate: DAY_A,
        }),
        1,
        "duplicate same-day media must not double-score",
      );
      assert.equal(
        await activeLedgerCount({
          photographerId: ctx.photo.userId,
          surferId: ctx.other.userId,
          beachId: ctx.beach.id,
          localDate: DAY_A,
        }),
        1,
        "second surfer same photographer/date/beach must score independently (and dup suppressed)",
      );
      assert.equal(
        await activeLedgerCount({
          photographerId: ctx.photo.userId,
          surferId: ctx.surfer.userId,
          beachId: otherBeach.id,
          localDate: DAY_A,
        }),
        1,
        "second beach same surfer/photographer/date must score independently (and dup suppressed)",
      );
      assert.equal(
        await activeLedgerCount({
          photographerId: ctx.other.userId,
          surferId: ctx.surfer.userId,
          beachId: ctx.beach.id,
          localDate: DAY_A,
        }),
        1,
        "second photographer same surfer/date/beach must score independently (and dup suppressed)",
      );

      // Mar 10 (surfer), Mar 10 (other surfer), Mar 10 trestles, Mar 11, Mar 31 = 5
      // (Apr 1 separate). Second photographer's point is not on this board name.
      const marchDates = new Set(
        (
          await ctx.admin
            .from("beachhero_connection_ledger")
            .select("capture_local_date, beach_id, surfer_id, status")
            .eq("photographer_id", ctx.photo.userId)
            .eq("status", "active")
            .gte("capture_local_date", MONTH_MAR)
            .lt("capture_local_date", MONTH_APR)
        ).data?.map(
          (r) => `${r.capture_local_date}:${r.beach_id}:${r.surfer_id}`,
        ) ?? [],
      );
      assert.equal(
        marchDates.size,
        5,
        `expected 5 March connections, got ${[...marchDates]}`,
      );

      const publicLive = await guest
        .from("beachhero_public_rankings")
        .select(
          "rank, display_name, connection_points, tied_with_previous, sort_key",
        )
        .eq("month_start", MONTH_MAR)
        .eq("display_name", "Hero18 Rank Photo")
        .maybeSingle();
      assert.equal(publicLive.error, null, publicLive.error?.message);
      assert.equal(publicLive.data?.connection_points, 5);
      assert.equal(publicLive.data?.rank, 1);

      for (const key of Object.keys(publicLive.data ?? {})) {
        assert.ok(
          !/photographer_id|surfer_id|claim|beach|capture|email|note|gps|lat|lng|closed_by/i.test(
            key,
          ),
          `public ranking leaked field: ${key}`,
        );
      }

      const aprilLive = await guest
        .from("beachhero_public_rankings")
        .select("connection_points")
        .eq("month_start", MONTH_APR)
        .eq("display_name", "Hero18 Rank Photo")
        .maybeSingle();
      assert.equal(aprilLive.data?.connection_points, 1);

      const otherPhotoLive = await guest
        .from("beachhero_public_rankings")
        .select("connection_points")
        .eq("month_start", MONTH_MAR)
        .eq("display_name", "Hero18 Rank Other Photo")
        .maybeSingle();
      assert.equal(
        otherPhotoLive.data?.connection_points,
        1,
        "second photographer must receive their own independent March point",
      );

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
            capture_local_date: "2019-03-20",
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
            capture_local_date: "2019-03-21",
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
            capture_local_date: "2019-03-22",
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
          (await ctx.activePoints(DAY_A))[0]?.points,
          1,
          "moderator update must not change ledger points",
        );

        const deleteMod = await ctx.moderator.client
          .from("beachhero_connection_ledger")
          .delete()
          .eq("photographer_id", ctx.photo.userId)
          .eq("capture_local_date", DAY_A);
        assert.ok(deleteMod.error, "moderator must not delete ledger rows");
        assert.equal(
          await activeLedgerCount({
            photographerId: ctx.photo.userId,
            surferId: ctx.surfer.userId,
            beachId: ctx.beach.id,
            localDate: DAY_A,
          }),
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

      // ctx.other participates in multi-dimension fixtures; use a stranger for
      // the cross-user ledger privacy check.
      const stranger = await createSignedInTestUser({
        label: "hero18-ledger-stranger",
        roles: ["photographer", "surfer"],
      });
      try {
        const strangerLedger = await stranger.client
          .from("beachhero_connection_ledger")
          .select("id")
          .eq("photographer_id", ctx.photo.userId);
        assert.equal(
          (strangerLedger.data ?? []).length,
          0,
          "other user must not read photographer ledger detail",
        );
      } finally {
        await ctx.admin.auth.admin.deleteUser(stranger.userId);
      }

      const ownPoints = await ctx.photo.client
        .from("beachhero_own_connection_points")
        .select("beach_name, capture_local_date, status, month_start");
      assert.equal(ownPoints.error, null, ownPoints.error?.message);
      assert.ok((ownPoints.data ?? []).length >= 5);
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
      assert.equal((await ctx.activePoints(DAY_BOUNDARY)).length, 0);

      const liveAfterDispute = await guest
        .from("beachhero_public_rankings")
        .select("connection_points")
        .eq("month_start", MONTH_MAR)
        .eq("display_name", "Hero18 Rank Photo")
        .maybeSingle();
      assert.equal(liveAfterDispute.data?.connection_points, 4);

      assertSuccess(
        await ctx.moderator.client.rpc("transition_identity_claim", {
          p_claim_id: claimBoundary,
          p_action: "resolve_approved",
          p_note: "Moderator restores independent verification for ranking test.",
          p_verification_method: "recognized_details",
        }),
      );
      assert.equal((await ctx.activePoints(DAY_BOUNDARY)).length, 1);

      await assertMonthAvailableForClose(ctx.admin, MONTH_MAR);
      const closed = await ctx.moderator.client.rpc("close_beachhero_month", {
        p_month_start: MONTH_MAR,
        p_notes: "integration archive secret note",
      });
      assert.equal(closed.error, null, closed.error?.message);
      closedMonths.push(MONTH_MAR);

      const archiveBefore = await guest
        .from("beachhero_public_archives")
        .select("display_name, connection_points, rank, sort_key")
        .eq("month_start", MONTH_MAR)
        .eq("display_name", "Hero18 Rank Photo")
        .single();
      assert.equal(archiveBefore.error, null, archiveBefore.error?.message);
      assert.equal(archiveBefore.data?.connection_points, 5);

      // Dim-c approved both primary and duplicate media; revoke the duplicate
      // first so reconcile cannot retarget onto it, then revoke the last claim.
      assertSuccess(
        await ctx.photo.client.rpc("transition_identity_claim", {
          p_claim_id: claimABeach2Dup,
          p_action: "revoke",
          p_note: "Clear dim-c duplicate before late archive freeze revoke.",
        }),
      );
      assertSuccess(
        await ctx.photo.client.rpc("transition_identity_claim", {
          p_claim_id: claimABeach2,
          p_action: "revoke",
          p_note: "Late revoke after archive for freeze test.",
        }),
      );

      const liveAfterRevoke = await guest
        .from("beachhero_public_rankings")
        .select("connection_points")
        .eq("month_start", MONTH_MAR)
        .eq("display_name", "Hero18 Rank Photo")
        .maybeSingle();
      assert.equal(liveAfterRevoke.data?.connection_points, 4);

      const archiveAfter = await guest
        .from("beachhero_public_archives")
        .select("connection_points")
        .eq("month_start", MONTH_MAR)
        .eq("display_name", "Hero18 Rank Photo")
        .single();
      assert.equal(archiveAfter.data?.connection_points, 5);

      const winners = await guest
        .from("beachhero_public_winners")
        .select("display_name, month_start, sort_key")
        .eq("month_start", MONTH_MAR)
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
          p_month_start: MONTH_APR,
        });
        assert.ok(photoClose.error, "non-moderators must not close months");
      } finally {
        await ctx.admin.auth.admin.deleteUser(plainCloser.userId);
      }
      const selfClose = await ctx.photo.client.rpc("close_beachhero_month", {
        p_month_start: MONTH_APR,
      });
      assert.ok(
        selfClose.error,
        "a photographer-moderator with points in the month must not close it",
      );
    } finally {
      // Delete only months this run successfully closed — never pre-existing data.
      await deleteClosuresForMonths(ctx.admin, closedMonths);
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
    const closedMonths: string[] = [];

    try {
      // Close an empty reserved past month for privacy column checks.
      await assertMonthAvailableForClose(admin, MONTH_MAY);
      assertSuccess(
        await moderator.client.rpc("close_beachhero_month", {
          p_month_start: MONTH_MAY,
          p_notes: "secret moderator note",
        }),
      );
      closedMonths.push(MONTH_MAY);

      assertDenied(
        await guest
          .from("beachhero_month_closures")
          .select("closed_by, notes")
          .eq("month_start", MONTH_MAY),
        "anon closed_by/notes",
      );

      assertDenied(
        await photo.client
          .from("beachhero_month_closures")
          .select("closed_by, notes")
          .eq("month_start", MONTH_MAY),
        "ordinary closed_by/notes",
      );

      const anonSafe = await guest
        .from("beachhero_public_month_closures")
        .select("month_start, closed_at")
        .eq("month_start", MONTH_MAY)
        .single();
      assert.equal(anonSafe.error, null, anonSafe.error?.message);
      assert.ok(anonSafe.data?.closed_at);
      for (const key of Object.keys(anonSafe.data ?? {})) {
        assert.ok(!/closed_by|notes/i.test(key), `safe view leaked ${key}`);
      }

      const internalRpc = await photo.client.rpc("beachhero_ranked_standings", {
        p_month_start: MONTH_MAY,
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
      await deleteClosuresForMonths(admin, closedMonths);
      await admin.auth.admin.deleteUser(photo.userId);
      await admin.auth.admin.deleteUser(moderator.userId);
    }
  });
});
