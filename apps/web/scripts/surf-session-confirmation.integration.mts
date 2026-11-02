/**
 * Authenticated API tests for HERO-12 confirmation + eligibility.
 *
 *   npm run test:surf-confirmation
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
) {
  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const email = `hero12-${label}-${Date.now()}@example.test`;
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

  const client = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signedIn = await client.auth.signInWithPassword({ email, password });
  assert.equal(signedIn.error, null, signedIn.error?.message);
  return { admin, client, userId };
}

async function beachId(client: SupabaseClient) {
  const { data, error } = await client
    .from("beaches")
    .select("id, timezone")
    .eq("slug", "rincon")
    .single();
  assert.equal(error, null, error?.message);
  assert.ok(data?.id);
  return data!;
}

describe("surf session confirmation + eligibility via authenticated API", () => {
  it("covers yes/no/skipped and blocks surfer self-approval", async () => {
    const { client, userId } = await signInAs("owner", ["surfer"]);
    const beach = await beachId(client);

    const draft = await client
      .from("surf_sessions")
      .insert({
        surfer_id: userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-21",
        start_at: "2026-10-21T15:00:00Z",
        end_at: "2026-10-21T17:00:00Z",
        status: "draft",
      })
      .select("id")
      .single();
    assert.equal(draft.error, null, draft.error?.message);

    const yes = await client.rpc("confirm_surf_session", {
      p_session_id: draft.data!.id,
      p_response: "yes",
      p_start_at: "2026-10-21T15:00:00Z",
      p_end_at: "2026-10-21T17:00:00Z",
      p_notes: "adjusted",
    });
    assert.equal(yes.error, null, yes.error?.message);
    assert.equal(yes.data?.status, "submitted");
    assert.equal(yes.data?.confirmation, "yes");
    assert.equal(yes.data?.eligible_minutes, 0);

    const forgedEligible = await client
      .from("surf_sessions")
      .update({ status: "eligible", eligible_minutes: 999 })
      .eq("id", draft.data!.id)
      .select("id, status, eligible_minutes");
    assert.ok(
      forgedEligible.error || (forgedEligible.data ?? []).length === 0,
      "surfer must not self-approve",
    );
    const afterForge = await client
      .from("surf_sessions")
      .select("status, eligible_minutes")
      .eq("id", draft.data!.id)
      .single();
    assert.notEqual(afterForge.data?.status, "eligible");
    assert.equal(afterForge.data?.eligible_minutes, 0);

    const deniedDraft = await client
      .from("surf_sessions")
      .insert({
        surfer_id: userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-22",
        start_at: "2026-10-22T15:00:00Z",
        end_at: "2026-10-22T16:00:00Z",
        status: "draft",
      })
      .select("id")
      .single();
    assert.equal(deniedDraft.error, null, deniedDraft.error?.message);

    const no = await client.rpc("confirm_surf_session", {
      p_session_id: deniedDraft.data!.id,
      p_response: "no",
    });
    assert.equal(no.error, null, no.error?.message);
    assert.equal(no.data?.status, "rejected");
    assert.equal(no.data?.confirmation, "no");
    assert.equal(no.data?.eligible_minutes, 0);

    const skippedDraft = await client
      .from("surf_sessions")
      .insert({
        surfer_id: userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-23",
        start_at: "2026-10-23T15:00:00Z",
        end_at: "2026-10-23T16:00:00Z",
        status: "draft",
      })
      .select("id")
      .single();
    assert.equal(skippedDraft.error, null, skippedDraft.error?.message);

    const skipped = await client.rpc("confirm_surf_session", {
      p_session_id: skippedDraft.data!.id,
      p_response: "skipped",
    });
    assert.equal(skipped.error, null, skipped.error?.message);
    assert.equal(skipped.data?.status, "draft");
    assert.equal(skipped.data?.confirmation, "skipped");

    const reviewAsSurfer = await client.rpc("review_surf_session_eligibility", {
      p_session_id: draft.data!.id,
      p_decision: "eligible",
      p_review_notes: "nope",
    });
    assert.ok(reviewAsSurfer.error, "surfer must not review eligibility");
  });

  it("lets moderators freeze eligible minutes and blocks reviewed tampering", async () => {
    const surfer = await signInAs("eligible-owner", ["surfer"]);
    const moderator = await signInAs("reviewer", ["moderator", "surfer"]);
    const beach = await beachId(surfer.client);

    const draft = await surfer.client
      .from("surf_sessions")
      .insert({
        surfer_id: surfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-24",
        start_at: "2026-10-24T14:00:00Z",
        end_at: "2026-10-24T16:30:00Z",
        status: "draft",
      })
      .select("id, duration_minutes")
      .single();
    assert.equal(draft.error, null, draft.error?.message);

    const yes = await surfer.client.rpc("confirm_surf_session", {
      p_session_id: draft.data!.id,
      p_response: "yes",
    });
    assert.equal(yes.error, null, yes.error?.message);

    const approved = await moderator.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: draft.data!.id,
        p_decision: "eligible",
        p_review_notes: "ok",
      },
    );
    assert.equal(approved.error, null, approved.error?.message);
    assert.equal(approved.data?.status, "eligible");
    assert.equal(
      approved.data?.eligible_minutes,
      draft.data!.duration_minutes,
    );

    const tamper = await surfer.client
      .from("surf_sessions")
      .update({
        end_at: "2026-10-24T18:00:00Z",
        eligible_minutes: 9999,
      })
      .eq("id", draft.data!.id)
      .select("id");
    assert.ok(
      tamper.error || (tamper.data ?? []).length === 0,
      "surfer must not change reviewed evidence or eligible minutes",
    );

    const still = await moderator.client
      .from("surf_sessions")
      .select("status, eligible_minutes, end_at")
      .eq("id", draft.data!.id)
      .single();
    assert.equal(still.data?.status, "eligible");
    assert.equal(still.data?.eligible_minutes, draft.data!.duration_minutes);
    assert.equal(still.data?.end_at, "2026-10-24T16:30:00+00:00");

    // Foreign private session access denied.
    const other = await signInAs("other", ["surfer"]);
    const peek = await other.client
      .from("surf_sessions")
      .select("id")
      .eq("id", draft.data!.id);
    assert.equal((peek.data ?? []).length, 0);

    const foreignConfirm = await other.client.rpc("confirm_surf_session", {
      p_session_id: draft.data!.id,
      p_response: "yes",
    });
    assert.ok(foreignConfirm.error, "cannot confirm another surfer session");
  });

  it("invalidates stale Yes on evidence edits and blocks draft approval", async () => {
    const surfer = await signInAs("stale-owner", ["surfer"]);
    const moderator = await signInAs("stale-mod", ["moderator"]);
    const beach = await beachId(surfer.client);

    const draft = await surfer.client
      .from("surf_sessions")
      .insert({
        surfer_id: surfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-28",
        start_at: "2026-10-28T14:00:00Z",
        end_at: "2026-10-28T16:00:00Z",
        status: "draft",
      })
      .select("id")
      .single();
    assert.equal(draft.error, null, draft.error?.message);

    const yes = await surfer.client.rpc("confirm_surf_session", {
      p_session_id: draft.data!.id,
      p_response: "yes",
    });
    assert.equal(yes.error, null, yes.error?.message);
    assert.equal(yes.data?.confirmation, "yes");

    const drifted = await surfer.client
      .from("surf_sessions")
      .update({ end_at: "2026-10-28T20:00:00Z" })
      .eq("id", draft.data!.id)
      .select("id, status, confirmation, eligible_minutes")
      .single();
    assert.equal(drifted.error, null, drifted.error?.message);
    assert.equal(drifted.data?.status, "draft");
    assert.equal(drifted.data?.confirmation, "pending");
    assert.equal(drifted.data?.eligible_minutes, 0);

    const approveStale = await moderator.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: draft.data!.id,
        p_decision: "eligible",
        p_review_notes: "stale",
      },
    );
    assert.ok(approveStale.error, "draft/stale confirmation must not be approved");

    const reconfirm = await surfer.client.rpc("confirm_surf_session", {
      p_session_id: draft.data!.id,
      p_response: "yes",
      p_start_at: "2026-10-28T14:00:00Z",
      p_end_at: "2026-10-28T20:00:00Z",
    });
    assert.equal(reconfirm.error, null, reconfirm.error?.message);
    assert.equal(reconfirm.data?.status, "submitted");
    assert.equal(reconfirm.data?.confirmation, "yes");

    const approved = await moderator.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: draft.data!.id,
        p_decision: "eligible",
        p_review_notes: "reconfirmed hours",
      },
    );
    assert.equal(approved.error, null, approved.error?.message);
    assert.equal(approved.data?.status, "eligible");
    assert.equal(approved.data?.eligible_minutes, 360);
  });

  it("blocks moderator direct eligible_minutes bypass; RPC computes hours", async () => {
    const surfer = await signInAs("bypass-owner", ["surfer"]);
    const moderator = await signInAs("bypass-mod", ["moderator"]);
    const beach = await beachId(surfer.client);

    const draft = await surfer.client
      .from("surf_sessions")
      .insert({
        surfer_id: surfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-29",
        start_at: "2026-10-29T15:00:00Z",
        end_at: "2026-10-29T17:00:00Z",
        status: "draft",
      })
      .select("id, duration_minutes")
      .single();
    assert.equal(draft.error, null, draft.error?.message);

    const yes = await surfer.client.rpc("confirm_surf_session", {
      p_session_id: draft.data!.id,
      p_response: "yes",
    });
    assert.equal(yes.error, null, yes.error?.message);

    const direct = await moderator.client
      .from("surf_sessions")
      .update({
        status: "eligible",
        eligible_minutes: 999999,
        review_notes: "direct bypass",
      })
      .eq("id", draft.data!.id)
      .select("id, status, eligible_minutes");
    assert.ok(
      direct.error || (direct.data ?? []).length === 0,
      "moderator direct eligible update must fail",
    );

    const still = await moderator.client
      .from("surf_sessions")
      .select("status, eligible_minutes")
      .eq("id", draft.data!.id)
      .single();
    assert.notEqual(still.data?.status, "eligible");
    assert.equal(still.data?.eligible_minutes, 0);

    const viaRpc = await moderator.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: draft.data!.id,
        p_decision: "eligible",
        p_review_notes: "rpc path",
      },
    );
    assert.equal(viaRpc.error, null, viaRpc.error?.message);
    assert.equal(viaRpc.data?.status, "eligible");
    assert.equal(
      viaRpc.data?.eligible_minutes,
      draft.data!.duration_minutes,
    );
  });

  it("rejects eligible with modified times and requires reconfirm after correction", async () => {
    const surfer = await signInAs("reconfirm-owner", ["surfer"]);
    const moderator = await signInAs("reconfirm-mod", ["moderator"]);
    const beach = await beachId(surfer.client);

    const draft = await surfer.client
      .from("surf_sessions")
      .insert({
        surfer_id: surfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-30",
        start_at: "2026-10-30T14:00:00Z",
        end_at: "2026-10-30T16:00:00Z",
        status: "draft",
      })
      .select("id")
      .single();
    assert.equal(draft.error, null, draft.error?.message);

    const yes = await surfer.client.rpc("confirm_surf_session", {
      p_session_id: draft.data!.id,
      p_response: "yes",
    });
    assert.equal(yes.error, null, yes.error?.message);

    const eligibleWithTimes = await moderator.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: draft.data!.id,
        p_decision: "eligible",
        p_review_notes: "no time rewrite",
        p_start_at: "2026-10-30T14:00:00Z",
        p_end_at: "2026-10-30T18:00:00Z",
      },
    );
    assert.ok(
      eligibleWithTimes.error,
      "eligible must not change surfing times",
    );

    const corrected = await moderator.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: draft.data!.id,
        p_decision: "corrected",
        p_review_notes: "moderator adjusted",
        p_start_at: "2026-10-30T14:30:00Z",
        p_end_at: "2026-10-30T16:00:00Z",
      },
    );
    assert.equal(corrected.error, null, corrected.error?.message);
    assert.equal(corrected.data?.status, "corrected");
    assert.equal(corrected.data?.confirmation, "pending");
    assert.equal(corrected.data?.eligible_minutes, 0);

    const approveWithoutReconfirm = await moderator.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: draft.data!.id,
        p_decision: "eligible",
        p_review_notes: "too soon",
      },
    );
    assert.ok(
      approveWithoutReconfirm.error,
      "corrected without reconfirm must not be eligible",
    );

    const reconfirm = await surfer.client.rpc("confirm_surf_session", {
      p_session_id: draft.data!.id,
      p_response: "yes",
      p_start_at: "2026-10-30T14:30:00Z",
      p_end_at: "2026-10-30T16:00:00Z",
    });
    assert.equal(reconfirm.error, null, reconfirm.error?.message);
    assert.equal(reconfirm.data?.status, "submitted");
    assert.equal(reconfirm.data?.confirmation, "yes");

    const audits = await surfer.client
      .from("session_audit_events")
      .select("event_type")
      .eq("surf_session_id", draft.data!.id);
    assert.ok(
      (audits.data ?? []).some((row) => row.event_type === "eligibility_corrected"),
      "correction must audit",
    );
    assert.ok(
      (audits.data ?? []).some((row) => row.event_type === "confirmation_yes"),
      "reconfirm must audit",
    );

    const approved = await moderator.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: draft.data!.id,
        p_decision: "eligible",
        p_review_notes: "after reconfirm",
      },
    );
    assert.equal(approved.error, null, approved.error?.message);
    assert.equal(approved.data?.status, "eligible");
    assert.equal(approved.data?.eligible_minutes, 90);
  });

  it("lets dual-role owners confirm but blocks self-review; other moderator can approve", async () => {
    const dual = await signInAs("dual-role", ["surfer", "moderator"]);
    const otherMod = await signInAs("other-mod", ["moderator"]);
    const beach = await beachId(dual.client);

    const draft = await dual.client
      .from("surf_sessions")
      .insert({
        surfer_id: dual.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-31",
        start_at: "2026-10-31T15:00:00Z",
        end_at: "2026-10-31T17:00:00Z",
        status: "draft",
      })
      .select("id, duration_minutes")
      .single();
    assert.equal(draft.error, null, draft.error?.message);

    const yes = await dual.client.rpc("confirm_surf_session", {
      p_session_id: draft.data!.id,
      p_response: "yes",
    });
    assert.equal(yes.error, null, yes.error?.message);
    assert.equal(yes.data?.status, "submitted");
    assert.equal(yes.data?.confirmation, "yes");

    const forged = await dual.client
      .from("surf_sessions")
      .update({
        status: "eligible",
        eligible_minutes: 999999,
        confirmation: "yes",
      })
      .eq("id", draft.data!.id)
      .select("id, status, eligible_minutes");
    assert.ok(
      forged.error || (forged.data ?? []).length === 0,
      "dual-role must not directly forge eligibility",
    );

    const selfEligible = await dual.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: draft.data!.id,
        p_decision: "eligible",
        p_review_notes: "self-review must fail",
      },
    );
    assert.ok(selfEligible.error, "dual-role owner must not self-approve");

    const selfReject = await dual.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: draft.data!.id,
        p_decision: "rejected",
        p_review_notes: "self-reject must fail",
      },
    );
    assert.ok(selfReject.error, "dual-role owner must not self-reject");

    const selfCorrect = await dual.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: draft.data!.id,
        p_decision: "corrected",
        p_review_notes: "self-correct must fail",
        p_start_at: "2026-10-31T15:15:00Z",
        p_end_at: "2026-10-31T17:00:00Z",
      },
    );
    assert.ok(selfCorrect.error, "dual-role owner must not self-correct");

    const still = await dual.client
      .from("surf_sessions")
      .select("status, eligible_minutes")
      .eq("id", draft.data!.id)
      .single();
    assert.equal(still.data?.status, "submitted");
    assert.equal(still.data?.eligible_minutes, 0);

    const approved = await otherMod.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: draft.data!.id,
        p_decision: "eligible",
        p_review_notes: "independent moderator approval",
      },
    );
    assert.equal(approved.error, null, approved.error?.message);
    assert.equal(approved.data?.status, "eligible");
    assert.equal(
      approved.data?.eligible_minutes,
      draft.data!.duration_minutes,
    );
  });

  it("blocks eligible approval for denied sessions and requires notes for anomalies", async () => {
    const surfer = await signInAs("anomaly-owner", ["surfer"]);
    const moderator = await signInAs("anomaly-mod", ["moderator"]);
    const beach = await beachId(surfer.client);

    const denied = await surfer.client
      .from("surf_sessions")
      .insert({
        surfer_id: surfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-25",
        start_at: "2026-10-25T14:00:00Z",
        end_at: "2026-10-25T15:00:00Z",
        status: "draft",
      })
      .select("id")
      .single();
    assert.equal(denied.error, null, denied.error?.message);
    const no = await surfer.client.rpc("confirm_surf_session", {
      p_session_id: denied.data!.id,
      p_response: "no",
    });
    assert.equal(no.error, null, no.error?.message);

    const approveDenied = await moderator.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: denied.data!.id,
        p_decision: "eligible",
        p_review_notes: "should fail",
      },
    );
    assert.ok(approveDenied.error, "denied sessions cannot become eligible");

    const long = await surfer.client
      .from("surf_sessions")
      .insert({
        surfer_id: surfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-26",
        start_at: "2026-10-26T14:00:00Z",
        end_at: "2026-10-27T11:00:00Z",
        status: "draft",
      })
      .select("id, duration_minutes, duration_anomaly")
      .single();
    assert.equal(long.error, null, long.error?.message);
    assert.equal(long.data?.duration_anomaly, true);

    const yesLong = await surfer.client.rpc("confirm_surf_session", {
      p_session_id: long.data!.id,
      p_response: "yes",
    });
    assert.equal(yesLong.error, null, yesLong.error?.message);
    assert.equal(yesLong.data?.status, "needs_review");

    const noNotes = await moderator.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: long.data!.id,
        p_decision: "eligible",
        p_review_notes: null,
      },
    );
    assert.ok(noNotes.error, "long sessions require review notes");

    const withNotes = await moderator.client.rpc(
      "review_surf_session_eligibility",
      {
        p_session_id: long.data!.id,
        p_decision: "eligible",
        p_review_notes: "verified marathon session",
      },
    );
    assert.equal(withNotes.error, null, withNotes.error?.message);
    assert.equal(withNotes.data?.status, "eligible");
    assert.equal(
      withNotes.data?.eligible_minutes,
      long.data!.duration_minutes,
    );
  });
});
