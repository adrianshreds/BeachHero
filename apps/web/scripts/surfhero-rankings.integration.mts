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
  const email = `hero14-${label}-${Date.now()}@example.test`;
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

    const draftA = await surfer.client
      .from("surf_sessions")
      .insert({
        surfer_id: surfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2025-05-12",
        start_at: "2025-05-12T15:00:00Z",
        end_at: "2025-05-12T18:00:00Z",
        status: "draft",
      })
      .select("id, duration_minutes")
      .single();
    assert.equal(draftA.error, null, draftA.error?.message);

    const yesA = await surfer.client.rpc("confirm_surf_session", {
      p_session_id: draftA.data!.id,
      p_response: "yes",
    });
    assert.equal(yesA.error, null, yesA.error?.message);

    const draftB = await other.client
      .from("surf_sessions")
      .insert({
        surfer_id: other.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2025-05-13",
        start_at: "2025-05-13T15:00:00Z",
        end_at: "2025-05-13T17:00:00Z",
        status: "draft",
      })
      .select("id")
      .single();
    assert.equal(draftB.error, null, draftB.error?.message);
    assert.equal(
      (
        await other.client.rpc("confirm_surf_session", {
          p_session_id: draftB.data!.id,
          p_response: "yes",
        })
      ).error,
      null,
    );

    const otherBeachDraft = await other.client
      .from("surf_sessions")
      .insert({
        surfer_id: other.userId,
        beach_id: otherBeach.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2025-05-14",
        start_at: "2025-05-14T15:00:00Z",
        end_at: "2025-05-14T19:00:00Z",
        status: "draft",
      })
      .select("id")
      .single();
    assert.equal(otherBeachDraft.error, null, otherBeachDraft.error?.message);
    assert.equal(
      (
        await other.client.rpc("confirm_surf_session", {
          p_session_id: otherBeachDraft.data!.id,
          p_response: "yes",
        })
      ).error,
      null,
    );

    // Pending / unapproved must not appear.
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
          p_session_id: draftA.data!.id,
          p_decision: "eligible",
          p_review_notes: "ok",
        })
      ).error,
      null,
    );
    assert.equal(
      (
        await moderator.client.rpc("review_surf_session_eligibility", {
          p_session_id: draftB.data!.id,
          p_decision: "eligible",
          p_review_notes: "ok",
        })
      ).error,
      null,
    );
    assert.equal(
      (
        await moderator.client.rpc("review_surf_session_eligibility", {
          p_session_id: otherBeachDraft.data!.id,
          p_decision: "eligible",
          p_review_notes: "ok",
        })
      ).error,
      null,
    );

    const publicLive = await guest
      .from("surfhero_public_rankings")
      .select("rank, display_name, eligible_minutes, tied_with_previous")
      .eq("beach_slug", "rincon")
      .eq("month_start", "2025-05-01")
      .order("rank");
    assert.equal(publicLive.error, null, publicLive.error?.message);
    assert.equal(publicLive.data?.[0]?.display_name, "Rank Surfer A");
    assert.equal(publicLive.data?.[0]?.eligible_minutes, 180);
    assert.equal(publicLive.data?.[1]?.display_name, "Rank Surfer B");
    assert.equal(publicLive.data?.[1]?.eligible_minutes, 120);

    // Beach separation.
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

    // Privacy: public payload must not include private keys.
    for (const row of publicLive.data ?? []) {
      for (const key of Object.keys(row)) {
        assert.ok(
          !/surfer_id|email|start|end|note|gps|lat|lng|audit|reviewed/i.test(key),
          `public ranking leaked field: ${key}`,
        );
      }
    }

    // Surfer cannot forge standings.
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

    // Archive May 2025 (ended) and ensure late rejection freezes archive.
    const closed = await moderator.client.rpc("close_surfhero_month", {
      p_beach_id: beach.id,
      p_month_start: "2025-05-01",
      p_notes: "integration archive",
    });
    assert.equal(closed.error, null, closed.error?.message);

    const archiveBefore = await guest
      .from("surfhero_public_archives")
      .select("display_name, eligible_minutes, rank")
      .eq("beach_slug", "rincon")
      .eq("month_start", "2025-05-01")
      .eq("display_name", "Rank Surfer A")
      .single();
    assert.equal(archiveBefore.error, null, archiveBefore.error?.message);
    assert.equal(archiveBefore.data?.eligible_minutes, 180);

    const rejected = await moderator.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: draftA.data!.id,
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
      .select("display_name, month_start")
      .eq("beach_slug", "rincon")
      .eq("month_start", "2025-05-01");
    assert.equal(winners.data?.[0]?.display_name, "Rank Surfer A");

    const surferClose = await surfer.client.rpc("close_surfhero_month", {
      p_beach_id: otherBeach.id,
      p_month_start: "2025-05-01",
    });
    assert.ok(surferClose.error, "non-moderators must not close months");
  });
});
