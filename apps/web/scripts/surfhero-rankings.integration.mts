/**
 * Authenticated API tests for HERO-14 SurfHero rankings.
 *
 *   npm run test:surfhero-rankings
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const anon =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const service =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

async function signInAs(
  label: string,
  roles: Array<"surfer" | "moderator">,
  displayName: string,
) {
  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const email = `hero14-${label}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`;
  const password = "SurfCode1";
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert.equal(created.error, null, created.error?.message);
  const userId = created.data.user!.id;
  for (const role of roles) {
    await admin.from("user_roles").insert({ user_id: userId, role });
  }
  await admin.from("profiles").update({ display_name: displayName }).eq("id", userId);

  const client = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signedIn = await client.auth.signInWithPassword({ email, password });
  assert.equal(signedIn.error, null, signedIn.error?.message);
  return { admin, client, userId };
}

async function beachBySlug(client: SupabaseClient, slug: string) {
  const { data, error } = await client
    .from("beaches")
    .select("id, slug, timezone")
    .eq("slug", slug)
    .single();
  assert.equal(error, null, error?.message);
  return data!;
}

async function createConfirmedSession(opts: {
  client: SupabaseClient;
  userId: string;
  beachId: string;
  localDate: string;
  startAt: string;
  endAt: string;
}) {
  const draft = await opts.client
    .from("surf_sessions")
    .insert({
      surfer_id: opts.userId,
      beach_id: opts.beachId,
      source: "self_reported",
      purpose: "surf_hours",
      local_surf_date: opts.localDate,
      start_at: opts.startAt,
      end_at: opts.endAt,
      status: "draft",
    })
    .select("id, duration_minutes")
    .single();
  assert.equal(draft.error, null, draft.error?.message);
  const yes = await opts.client.rpc("confirm_surf_session", {
    p_session_id: draft.data!.id,
    p_response: "yes",
  });
  assert.equal(yes.error, null, yes.error?.message);
  return draft.data!;
}

describe("SurfHero monthly rankings via authenticated API", () => {
  it("aggregates eligible hours, hides private fields, and freezes archives", async () => {
    const surfer = await signInAs("rank-a", ["surfer"], "Rank Surfer A");
    const other = await signInAs("rank-b", ["surfer"], "Rank Surfer B");
    const moderator = await signInAs("rank-mod", ["moderator", "surfer"], "Rank Mod");
    const guest = createClient(url, anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const beach = await beachBySlug(surfer.client, "rincon");
    const otherBeach = await beachBySlug(surfer.client, "trestles");

    const draftA = await createConfirmedSession({
      client: surfer.client,
      userId: surfer.userId,
      beachId: beach.id,
      localDate: "2025-05-12",
      startAt: "2025-05-12T15:00:00Z",
      endAt: "2025-05-12T18:00:00Z",
    });
    const draftB = await createConfirmedSession({
      client: other.client,
      userId: other.userId,
      beachId: beach.id,
      localDate: "2025-05-13",
      startAt: "2025-05-13T15:00:00Z",
      endAt: "2025-05-13T17:00:00Z",
    });
    const otherBeachDraft = await createConfirmedSession({
      client: other.client,
      userId: other.userId,
      beachId: otherBeach.id,
      localDate: "2025-05-14",
      startAt: "2025-05-14T15:00:00Z",
      endAt: "2025-05-14T19:00:00Z",
    });

    const publicBefore = await guest
      .from("surfhero_public_rankings")
      .select("*")
      .eq("beach_slug", "rincon")
      .eq("month_start", "2025-05-01")
      .eq("display_name", "Rank Surfer A");
    assert.equal(publicBefore.error, null, publicBefore.error?.message);
    assert.equal((publicBefore.data ?? []).length, 0);

    assert.equal(
      (
        await moderator.client.rpc("review_surf_session_eligibility", {
          p_session_id: draftA.id,
          p_decision: "eligible",
          p_review_notes: "ok",
        })
      ).error,
      null,
    );
    assert.equal(
      (
        await moderator.client.rpc("review_surf_session_eligibility", {
          p_session_id: draftB.id,
          p_decision: "eligible",
          p_review_notes: "ok",
        })
      ).error,
      null,
    );
    assert.equal(
      (
        await moderator.client.rpc("review_surf_session_eligibility", {
          p_session_id: otherBeachDraft.id,
          p_decision: "eligible",
          p_review_notes: "ok",
        })
      ).error,
      null,
    );

    const publicLive = await guest
      .from("surfhero_public_rankings")
      .select(
        "rank, display_name, eligible_minutes, tied_with_previous, sort_key",
      )
      .eq("beach_slug", "rincon")
      .eq("month_start", "2025-05-01")
      .order("sort_key");
    assert.equal(publicLive.error, null, publicLive.error?.message);
    assert.equal(publicLive.data?.[0]?.display_name, "Rank Surfer A");
    assert.equal(publicLive.data?.[0]?.eligible_minutes, 180);
    assert.equal(publicLive.data?.[1]?.display_name, "Rank Surfer B");
    assert.equal(publicLive.data?.[1]?.eligible_minutes, 120);

    const trestlesBoard = await guest
      .from("surfhero_public_rankings")
      .select("display_name, eligible_minutes")
      .eq("beach_slug", "trestles")
      .eq("month_start", "2025-05-01");
    assert.equal(
      trestlesBoard.data?.some((row) => row.display_name === "Rank Surfer B"),
      true,
    );
    assert.equal(
      trestlesBoard.data?.some((row) => row.display_name === "Rank Surfer A"),
      false,
    );

    for (const row of publicLive.data ?? []) {
      for (const key of Object.keys(row)) {
        assert.ok(
          !/surfer_id|email|start|end|note|gps|lat|lng|audit|reviewed|closed_by/i.test(
            key,
          ),
          `public ranking leaked field: ${key}`,
        );
      }
    }

    const forge = await surfer.client.from("surfhero_monthly_standings").insert({
      beach_id: beach.id,
      month_start: "2026-09-01",
      surfer_id: surfer.userId,
      eligible_minutes: 99999,
    });
    assert.ok(forge.error, "surfer must not insert standings");

    const rawRead = await guest.from("surfhero_monthly_standings").select("*");
    assert.ok(
      rawRead.error || (rawRead.data ?? []).length === 0,
      "anon must not read raw standings with surfer ids",
    );

    const closed = await moderator.client.rpc("close_surfhero_month", {
      p_beach_id: beach.id,
      p_month_start: "2025-05-01",
      p_notes: "integration archive secret note",
    });
    assert.equal(closed.error, null, closed.error?.message);

    const archiveBefore = await guest
      .from("surfhero_public_archives")
      .select("display_name, eligible_minutes, rank, sort_key")
      .eq("beach_slug", "rincon")
      .eq("month_start", "2025-05-01")
      .eq("display_name", "Rank Surfer A")
      .single();
    assert.equal(archiveBefore.error, null, archiveBefore.error?.message);
    assert.equal(archiveBefore.data?.eligible_minutes, 180);

    const rejected = await moderator.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: draftA.id,
        p_decision: "rejected",
        p_review_notes: "late correction",
      },
    );
    assert.equal(rejected.error, null, rejected.error?.message);

    const liveAfter = await guest
      .from("surfhero_public_rankings")
      .select("display_name")
      .eq("beach_slug", "rincon")
      .eq("month_start", "2025-05-01")
      .eq("display_name", "Rank Surfer A");
    assert.equal((liveAfter.data ?? []).length, 0);

    const archiveAfter = await guest
      .from("surfhero_public_archives")
      .select("eligible_minutes")
      .eq("beach_slug", "rincon")
      .eq("month_start", "2025-05-01")
      .eq("display_name", "Rank Surfer A")
      .single();
    assert.equal(archiveAfter.data?.eligible_minutes, 180);

    const winners = await guest
      .from("surfhero_public_winners")
      .select("display_name, month_start, sort_key")
      .eq("beach_slug", "rincon")
      .eq("month_start", "2025-05-01")
      .order("sort_key");
    assert.equal(winners.data?.[0]?.display_name, "Rank Surfer A");

    const surferClose = await surfer.client.rpc("close_surfhero_month", {
      p_beach_id: otherBeach.id,
      p_month_start: "2025-05-01",
    });
    assert.ok(surferClose.error, "non-moderators must not close months");
  });

  it("blocks anon and ordinary users from closure secrets and internal RPCs", async () => {
    const surfer = await signInAs("privacy", ["surfer"], "Privacy Surfer");
    const moderator = await signInAs(
      "privacy-mod",
      ["moderator", "surfer"],
      "Privacy Mod",
    );
    const guest = createClient(url, anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const beach = await beachBySlug(surfer.client, "malibu");

    const session = await createConfirmedSession({
      client: surfer.client,
      userId: surfer.userId,
      beachId: beach.id,
      localDate: "2025-04-10",
      startAt: "2025-04-10T16:00:00Z",
      endAt: "2025-04-10T17:00:00Z",
    });
    assert.equal(
      (
        await moderator.client.rpc("review_surf_session_eligibility", {
          p_session_id: session.id,
          p_decision: "eligible",
          p_review_notes: "ok",
        })
      ).error,
      null,
    );
    assert.equal(
      (
        await moderator.client.rpc("close_surfhero_month", {
          p_beach_id: beach.id,
          p_month_start: "2025-04-01",
          p_notes: "secret moderator note",
        })
      ).error,
      null,
    );

    const anonPrivate = await guest
      .from("surfhero_month_closures")
      .select("closed_by, notes")
      .eq("beach_id", beach.id)
      .eq("month_start", "2025-04-01");
    assert.ok(
      anonPrivate.error,
      "anon must not select closed_by/notes on closures",
    );

    const surferPrivate = await surfer.client
      .from("surfhero_month_closures")
      .select("closed_by, notes")
      .eq("beach_id", beach.id)
      .eq("month_start", "2025-04-01");
    assert.ok(
      surferPrivate.error,
      "ordinary authenticated users must not select closed_by/notes",
    );

    const anonSafe = await guest
      .from("surfhero_public_month_closures")
      .select("beach_id, month_start, closed_at, beach_slug")
      .eq("beach_slug", "malibu")
      .eq("month_start", "2025-04-01")
      .single();
    assert.equal(anonSafe.error, null, anonSafe.error?.message);
    assert.ok(anonSafe.data?.closed_at);
    for (const key of Object.keys(anonSafe.data ?? {})) {
      assert.ok(!/closed_by|notes/i.test(key), `safe view leaked ${key}`);
    }

    const star = await guest.from("surfhero_month_closures").select("*").limit(1);
    if (!star.error && (star.data?.[0] ?? null)) {
      for (const key of Object.keys(star.data![0]!)) {
        assert.ok(
          !/closed_by|notes/i.test(key),
          `anon * select leaked ${key}`,
        );
      }
    }

    const internalRpc = await surfer.client.rpc("surfhero_session_month_minutes", {
      p_beach_id: beach.id,
      p_start_at: "2025-04-10T16:00:00Z",
      p_end_at: "2025-04-10T17:00:00Z",
      p_eligible_minutes: 60,
    });
    assert.ok(
      internalRpc.error,
      "ordinary clients must not execute surfhero_session_month_minutes",
    );

    const refreshRpc = await surfer.client.rpc(
      "refresh_surfhero_standings_for_beach_month",
      {
        p_beach_id: beach.id,
        p_month_start: "2025-04-01",
      },
    );
    assert.ok(
      refreshRpc.error,
      "ordinary clients must not execute refresh_surfhero_standings_for_beach_month",
    );
  });

  it("converges standings under concurrent eligibility approvals", async () => {
    const surferA = await signInAs("conc-a", ["surfer"], "Conc Surfer A");
    const surferB = await signInAs("conc-b", ["surfer"], "Conc Surfer B");
    const mod1 = await signInAs("conc-mod-1", ["moderator", "surfer"], "Conc Mod 1");
    const mod2 = await signInAs("conc-mod-2", ["moderator", "surfer"], "Conc Mod 2");
    const guest = createClient(url, anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const rincon = await beachBySlug(surferA.client, "rincon");
    const trestles = await beachBySlug(surferA.client, "trestles");

    const sessionA = await createConfirmedSession({
      client: surferA.client,
      userId: surferA.userId,
      beachId: rincon.id,
      localDate: "2025-03-10",
      startAt: "2025-03-10T15:00:00Z",
      endAt: "2025-03-10T17:00:00Z",
    });
    const sessionB = await createConfirmedSession({
      client: surferB.client,
      userId: surferB.userId,
      beachId: rincon.id,
      localDate: "2025-03-11",
      startAt: "2025-03-11T15:00:00Z",
      endAt: "2025-03-11T18:00:00Z",
    });
    const otherBeach = await createConfirmedSession({
      client: surferB.client,
      userId: surferB.userId,
      beachId: trestles.id,
      localDate: "2025-03-12",
      startAt: "2025-03-12T15:00:00Z",
      endAt: "2025-03-12T16:00:00Z",
    });
    const crossMonth = await createConfirmedSession({
      client: surferA.client,
      userId: surferA.userId,
      beachId: rincon.id,
      localDate: "2025-03-31",
      startAt: "2025-04-01T05:00:00Z",
      endAt: "2025-04-01T09:00:00Z",
    });

    const [r1, r2, r3, r4] = await Promise.all([
      mod1.client.rpc("review_surf_session_eligibility", {
        p_session_id: sessionA.id,
        p_decision: "eligible",
        p_review_notes: "concurrent a",
      }),
      mod2.client.rpc("review_surf_session_eligibility", {
        p_session_id: sessionB.id,
        p_decision: "eligible",
        p_review_notes: "concurrent b",
      }),
      mod1.client.rpc("review_surf_session_eligibility", {
        p_session_id: otherBeach.id,
        p_decision: "eligible",
        p_review_notes: "concurrent other beach",
      }),
      mod2.client.rpc("review_surf_session_eligibility", {
        p_session_id: crossMonth.id,
        p_decision: "eligible",
        p_review_notes: "concurrent cross month",
      }),
    ]);
    assert.equal(r1.error, null, r1.error?.message);
    assert.equal(r2.error, null, r2.error?.message);
    assert.equal(r3.error, null, r3.error?.message);
    assert.equal(r4.error, null, r4.error?.message);

    const march = await guest
      .from("surfhero_public_rankings")
      .select("display_name, eligible_minutes, rank, sort_key")
      .eq("beach_slug", "rincon")
      .eq("month_start", "2025-03-01")
      .order("sort_key");
    assert.equal(march.error, null, march.error?.message);

    const a = march.data?.find((row) => row.display_name === "Conc Surfer A");
    const b = march.data?.find((row) => row.display_name === "Conc Surfer B");
    assert.ok(a, "concurrent approval must keep Surfer A standings");
    assert.ok(b, "concurrent approval must keep Surfer B standings");
    assert.equal(b?.eligible_minutes, 180);
    // A: 2h on Mar 10 + Mar slice of cross-month session.
    assert.ok(
      (a?.eligible_minutes ?? 0) >= 120,
      `A March minutes missing after concurrent refresh (${a?.eligible_minutes})`,
    );

    const totalMarch =
      (march.data ?? []).reduce((sum, row) => sum + row.eligible_minutes, 0);
    assert.ok(totalMarch >= 300, `March totals incomplete (${totalMarch})`);

    const trestlesBoard = await guest
      .from("surfhero_public_rankings")
      .select("display_name, eligible_minutes")
      .eq("beach_slug", "trestles")
      .eq("month_start", "2025-03-01");
    assert.equal(
      trestlesBoard.data?.find((row) => row.display_name === "Conc Surfer B")
        ?.eligible_minutes,
      60,
    );

    const april = await guest
      .from("surfhero_public_rankings")
      .select("display_name, eligible_minutes")
      .eq("beach_slug", "rincon")
      .eq("month_start", "2025-04-01");
    assert.ok(
      (april.data?.find((row) => row.display_name === "Conc Surfer A")
        ?.eligible_minutes ?? 0) > 0,
      "cross-month session must contribute April minutes",
    );
  });
});
