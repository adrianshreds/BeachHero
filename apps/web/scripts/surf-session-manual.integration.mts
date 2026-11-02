/**
 * Authenticated API tests for HERO-13 manual surf session logging.
 *
 *   npm run test:surf-sessions
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const anon =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const service =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

async function signInAsNewSurfer(label: string) {
  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const email = `hero13-${label}-${Date.now()}@example.test`;
  const password = "SurfCode1";
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert.equal(created.error, null, created.error?.message);
  const userId = created.data.user!.id;
  await admin.from("user_roles").insert({ user_id: userId, role: "surfer" });

  const client = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signedIn = await client.auth.signInWithPassword({ email, password });
  assert.equal(signedIn.error, null, signedIn.error?.message);
  return { admin, client, userId };
}

describe("manual surf session logging via authenticated API", () => {
  it("creates drafts, submits, audits, and blocks forged eligibility", async () => {
    const { client, userId } = await signInAsNewSurfer("owner");
    const { data: beach } = await client
      .from("beaches")
      .select("id, timezone")
      .eq("slug", "rincon")
      .single();
    assert.ok(beach?.id);

    const draft = await client
      .from("surf_sessions")
      .insert({
        surfer_id: userId,
        beach_id: beach!.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-12",
        start_at: "2026-10-12T14:00:00Z",
        end_at: "2026-10-12T16:00:00Z",
        status: "draft",
      })
      .select("id, status")
      .single();
    assert.equal(draft.error, null, draft.error?.message);
    assert.equal(draft.data?.status, "draft");

    const audits = await client
      .from("session_audit_events")
      .select("event_type")
      .eq("surf_session_id", draft.data!.id);
    assert.equal(audits.error, null, audits.error?.message);
    assert.ok(
      (audits.data ?? []).some((row) => row.event_type === "draft_created"),
      "draft create must audit",
    );

    const submit = await client
      .from("surf_sessions")
      .update({ status: "submitted" })
      .eq("id", draft.data!.id)
      .select("id, status")
      .single();
    assert.equal(submit.error, null, submit.error?.message);
    assert.equal(submit.data?.status, "submitted");

    const forged = await client
      .from("surf_sessions")
      .update({ status: "eligible" })
      .eq("id", draft.data!.id)
      .select("id, status");
    assert.ok(
      forged.error || (forged.data ?? []).length === 0,
      "surfer must not mark eligible",
    );

    const still = await client
      .from("surf_sessions")
      .select("status")
      .eq("id", draft.data!.id)
      .single();
    assert.notEqual(still.data?.status, "eligible");

    const overlap = await client.from("surf_sessions").insert({
      surfer_id: userId,
      beach_id: beach!.id,
      source: "self_reported",
      purpose: "surf_hours",
      local_surf_date: "2026-10-12",
      start_at: "2026-10-12T15:00:00Z",
      end_at: "2026-10-12T17:00:00Z",
      status: "submitted",
    });
    assert.ok(overlap.error, "overlapping submitted sessions must fail");

    const discovery = await client
      .from("footage_search_requests")
      .insert({
        surfer_id: userId,
        beach_id: beach!.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: "2026-10-15",
        approx_start_at: "2026-10-15T14:00:00Z",
        approx_end_at: "2026-10-15T16:00:00Z",
        consent_at: new Date().toISOString(),
        status: "submitted",
      })
      .select("id")
      .single();
    assert.equal(discovery.error, null, discovery.error?.message);

    const linked = await client.rpc("link_discovery_to_surf_session", {
      p_footage_search_id: discovery.data!.id,
      p_submit: false,
    });
    assert.equal(linked.error, null, linked.error?.message);
    assert.ok(linked.data);

    const linkedRow = await client
      .from("surf_sessions")
      .select("purpose, source, status")
      .eq("id", linked.data)
      .single();
    assert.equal(linkedRow.data?.purpose, "surf_hours");
    assert.equal(linkedRow.data?.source, "self_reported");
    assert.equal(linkedRow.data?.status, "draft");
  });

  it("blocks other surfers from reading or editing private sessions", async () => {
    const owner = await signInAsNewSurfer("private-owner");
    const other = await signInAsNewSurfer("intruder");
    const { data: beach } = await owner.client
      .from("beaches")
      .select("id")
      .eq("slug", "rincon")
      .single();
    assert.ok(beach?.id);

    const created = await owner.client
      .from("surf_sessions")
      .insert({
        surfer_id: owner.userId,
        beach_id: beach!.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-18",
        start_at: "2026-10-18T15:00:00Z",
        end_at: "2026-10-18T17:00:00Z",
        status: "draft",
      })
      .select("id")
      .single();
    assert.equal(created.error, null, created.error?.message);

    const peek = await other.client
      .from("surf_sessions")
      .select("id")
      .eq("id", created.data!.id);
    assert.equal((peek.data ?? []).length, 0);

    const hijack = await other.client
      .from("surf_sessions")
      .update({ surfer_notes: "nope" })
      .eq("id", created.data!.id)
      .select("id");
    assert.equal((hijack.data ?? []).length, 0);
  });

  it("enforces discovery↔SurfHero link integrity and concurrent reuse", async () => {
    const owner = await signInAsNewSurfer("link-owner");
    const other = await signInAsNewSurfer("link-intruder");
    const { data: beaches } = await owner.client
      .from("beaches")
      .select("id, slug")
      .in("slug", ["rincon", "trestles"]);
    const rincon = beaches?.find((b) => b.slug === "rincon");
    const trestles = beaches?.find((b) => b.slug === "trestles");
    assert.ok(rincon?.id);
    assert.ok(trestles?.id);

    const ownerSession = await owner.client
      .from("surf_sessions")
      .insert({
        surfer_id: owner.userId,
        beach_id: rincon!.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-20",
        start_at: "2026-10-20T15:00:00Z",
        end_at: "2026-10-20T17:00:00Z",
        status: "draft",
      })
      .select("id")
      .single();
    assert.equal(ownerSession.error, null, ownerSession.error?.message);

    const otherSession = await other.client
      .from("surf_sessions")
      .insert({
        surfer_id: other.userId,
        beach_id: rincon!.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-20",
        start_at: "2026-10-20T15:00:00Z",
        end_at: "2026-10-20T17:00:00Z",
        status: "draft",
      })
      .select("id")
      .single();
    assert.equal(otherSession.error, null, otherSession.error?.message);

    const discovery = await owner.client
      .from("footage_search_requests")
      .insert({
        surfer_id: owner.userId,
        beach_id: rincon!.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: "2026-10-20",
        approx_start_at: "2026-10-20T15:00:00Z",
        approx_end_at: "2026-10-20T17:00:00Z",
        consent_at: new Date().toISOString(),
        status: "submitted",
      })
      .select("id")
      .single();
    assert.equal(discovery.error, null, discovery.error?.message);

    // Cross-account attach must fail.
    const crossAttach = await owner.client.rpc("attach_surf_session_to_discovery", {
      p_footage_search_id: discovery.data!.id,
      p_session_id: otherSession.data!.id,
    });
    assert.ok(crossAttach.error, "owner must not attach another surfer's session");

    // Direct UPDATE linking foreign session must fail.
    const crossUpdate = await owner.client
      .from("footage_search_requests")
      .update({ surf_session_id: otherSession.data!.id })
      .eq("id", discovery.data!.id)
      .select("id");
    assert.ok(
      crossUpdate.error || (crossUpdate.data ?? []).length === 0,
      "direct cross-account discovery link must fail",
    );

    // Mismatched beach/date attach must fail.
    const mismatchSession = await owner.client
      .from("surf_sessions")
      .insert({
        surfer_id: owner.userId,
        beach_id: trestles!.id,
        source: "self_reported",
        purpose: "surf_hours",
        local_surf_date: "2026-10-21",
        start_at: "2026-10-21T16:00:00Z",
        end_at: "2026-10-21T18:00:00Z",
        status: "draft",
      })
      .select("id")
      .single();
    assert.equal(mismatchSession.error, null, mismatchSession.error?.message);

    const mismatchAttach = await owner.client.rpc(
      "attach_surf_session_to_discovery",
      {
        p_footage_search_id: discovery.data!.id,
        p_session_id: mismatchSession.data!.id,
      },
    );
    assert.ok(mismatchAttach.error, "mismatched beach/date attach must fail");

    // Valid attach succeeds.
    const okAttach = await owner.client.rpc("attach_surf_session_to_discovery", {
      p_footage_search_id: discovery.data!.id,
      p_session_id: ownerSession.data!.id,
    });
    assert.equal(okAttach.error, null, okAttach.error?.message);
    assert.equal(okAttach.data, ownerSession.data!.id);

    // Unauthorized rebinding must fail.
    const rebind = await owner.client.rpc("attach_surf_session_to_discovery", {
      p_footage_search_id: discovery.data!.id,
      p_session_id: mismatchSession.data!.id,
    });
    assert.ok(rebind.error, "rebinding an already-linked discovery must fail");

    const directRebind = await owner.client
      .from("footage_search_requests")
      .update({ surf_session_id: mismatchSession.data!.id })
      .eq("id", discovery.data!.id)
      .select("id");
    assert.ok(
      directRebind.error || (directRebind.data ?? []).length === 0,
      "direct rebind must fail",
    );

    // Cross-owner RPC on foreign discovery must fail.
    const foreignRpc = await other.client.rpc("link_discovery_to_surf_session", {
      p_footage_search_id: discovery.data!.id,
      p_submit: false,
    });
    assert.ok(foreignRpc.error, "other surfer must not link foreign discovery");

    // Concurrent link_discovery calls reuse one session (no orphans).
    const concurrentDiscovery = await owner.client
      .from("footage_search_requests")
      .insert({
        surfer_id: owner.userId,
        beach_id: rincon!.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: "2026-10-22",
        approx_start_at: "2026-10-22T15:00:00Z",
        approx_end_at: "2026-10-22T17:00:00Z",
        consent_at: new Date().toISOString(),
        status: "submitted",
      })
      .select("id")
      .single();
    assert.equal(
      concurrentDiscovery.error,
      null,
      concurrentDiscovery.error?.message,
    );

    const [first, second] = await Promise.all([
      owner.client.rpc("link_discovery_to_surf_session", {
        p_footage_search_id: concurrentDiscovery.data!.id,
        p_submit: false,
      }),
      owner.client.rpc("link_discovery_to_surf_session", {
        p_footage_search_id: concurrentDiscovery.data!.id,
        p_submit: false,
      }),
    ]);
    assert.equal(first.error, null, first.error?.message);
    assert.equal(second.error, null, second.error?.message);
    assert.equal(first.data, second.data, "concurrent links must reuse one session");

    const linkedDiscovery = await owner.client
      .from("footage_search_requests")
      .select("surf_session_id")
      .eq("id", concurrentDiscovery.data!.id)
      .single();
    assert.equal(linkedDiscovery.data?.surf_session_id, first.data);

    const linkedSessions = await owner.client
      .from("surf_sessions")
      .select("id")
      .eq("surfer_id", owner.userId)
      .eq("local_surf_date", "2026-10-22")
      .eq("beach_id", rincon!.id);
    assert.equal(
      (linkedSessions.data ?? []).length,
      1,
      "concurrent discovery linking must not leave orphan SurfHero sessions",
    );
  });

  it("keeps linked beach/date consistent, supports draft delete, and transactional create", async () => {
    const owner = await signInAsNewSurfer("lifetime");
    const { data: beaches } = await owner.client
      .from("beaches")
      .select("id, slug")
      .in("slug", ["rincon", "trestles"]);
    const rincon = beaches?.find((b) => b.slug === "rincon");
    const trestles = beaches?.find((b) => b.slug === "trestles");
    assert.ok(rincon?.id);
    assert.ok(trestles?.id);

    const discovery = await owner.client
      .from("footage_search_requests")
      .insert({
        surfer_id: owner.userId,
        beach_id: rincon!.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: "2026-10-25",
        approx_start_at: "2026-10-25T15:00:00Z",
        approx_end_at: "2026-10-25T17:00:00Z",
        consent_at: new Date().toISOString(),
        status: "submitted",
      })
      .select("id")
      .single();
    assert.equal(discovery.error, null, discovery.error?.message);

    const created = await owner.client.rpc("create_surf_session_from_discovery", {
      p_footage_search_id: discovery.data!.id,
      p_beach_id: rincon!.id,
      p_local_surf_date: "2026-10-25",
      p_start_at: "2026-10-25T15:00:00Z",
      p_end_at: "2026-10-25T17:00:00Z",
      p_notes: "transactional create",
      p_submit: false,
    });
    assert.equal(created.error, null, created.error?.message);
    assert.ok(created.data);

    const linked = await owner.client
      .from("footage_search_requests")
      .select("surf_session_id")
      .eq("id", discovery.data!.id)
      .single();
    assert.equal(linked.data?.surf_session_id, created.data);

    // Post-link discovery beach/date drift rejected.
    const driftDiscovery = await owner.client
      .from("footage_search_requests")
      .update({ local_surf_date: "2026-10-26" })
      .eq("id", discovery.data!.id)
      .select("id");
    assert.ok(
      driftDiscovery.error || (driftDiscovery.data ?? []).length === 0,
      "linked discovery date drift must fail",
    );

    // Post-link session beach/date drift rejected.
    const driftSession = await owner.client
      .from("surf_sessions")
      .update({
        beach_id: trestles!.id,
        local_surf_date: "2026-10-26",
      })
      .eq("id", created.data)
      .select("id");
    assert.ok(
      driftSession.error || (driftSession.data ?? []).length === 0,
      "linked session beach/date drift must fail",
    );

    // Time-only edit still works.
    const timeOnly = await owner.client
      .from("surf_sessions")
      .update({
        start_at: "2026-10-25T15:30:00Z",
        end_at: "2026-10-25T17:30:00Z",
      })
      .eq("id", created.data)
      .select("id")
      .single();
    assert.equal(timeOnly.error, null, timeOnly.error?.message);

    // Atomic linked correction keeps both aligned.
    const corrected = await owner.client.rpc("correct_linked_discovery_session", {
      p_session_id: created.data,
      p_beach_id: trestles!.id,
      p_local_surf_date: "2026-10-27",
      p_start_at: "2026-10-27T16:00:00Z",
      p_end_at: "2026-10-27T18:00:00Z",
      p_notes: "moved beach together",
      p_submit: false,
    });
    assert.equal(corrected.error, null, corrected.error?.message);

    const after = await owner.client
      .from("surf_sessions")
      .select("beach_id, local_surf_date")
      .eq("id", created.data)
      .single();
    const afterDiscovery = await owner.client
      .from("footage_search_requests")
      .select("beach_id, local_surf_date, surf_session_id")
      .eq("id", discovery.data!.id)
      .single();
    assert.equal(after.data?.beach_id, trestles!.id);
    assert.equal(after.data?.local_surf_date, "2026-10-27");
    assert.equal(afterDiscovery.data?.beach_id, trestles!.id);
    assert.equal(afterDiscovery.data?.local_surf_date, "2026-10-27");
    assert.equal(afterDiscovery.data?.surf_session_id, created.data);

    // Linked draft delete clears discovery link.
    const deleted = await owner.client
      .from("surf_sessions")
      .delete()
      .eq("id", created.data)
      .eq("status", "draft")
      .select("id");
    assert.equal(deleted.error, null, deleted.error?.message);
    assert.equal((deleted.data ?? []).length, 1);

    const cleared = await owner.client
      .from("footage_search_requests")
      .select("surf_session_id")
      .eq("id", discovery.data!.id)
      .single();
    assert.equal(cleared.data?.surf_session_id, null);

    // Failed transactional create (mismatch) leaves no orphan session.
    const beforeCount = await owner.client
      .from("surf_sessions")
      .select("id", { count: "exact", head: true })
      .eq("surfer_id", owner.userId);

    const failedCreate = await owner.client.rpc(
      "create_surf_session_from_discovery",
      {
        p_footage_search_id: discovery.data!.id,
        p_beach_id: rincon!.id,
        p_local_surf_date: "2026-10-25",
        p_start_at: "2026-10-25T15:00:00Z",
        p_end_at: "2026-10-25T17:00:00Z",
        p_notes: "should fail after correction moved discovery",
        p_submit: true,
      },
    );
    assert.ok(
      failedCreate.error,
      "create with mismatched beach/date against discovery must fail",
    );

    const afterCount = await owner.client
      .from("surf_sessions")
      .select("id", { count: "exact", head: true })
      .eq("surfer_id", owner.userId);
    assert.equal(
      afterCount.count ?? 0,
      beforeCount.count ?? 0,
      "failed discovery create must not leave orphan sessions",
    );

    // Concurrent transactional creates reuse one session.
    const freshDiscovery = await owner.client
      .from("footage_search_requests")
      .insert({
        surfer_id: owner.userId,
        beach_id: rincon!.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: "2026-10-28",
        approx_start_at: "2026-10-28T15:00:00Z",
        approx_end_at: "2026-10-28T17:00:00Z",
        consent_at: new Date().toISOString(),
        status: "submitted",
      })
      .select("id")
      .single();
    assert.equal(freshDiscovery.error, null, freshDiscovery.error?.message);

    const [a, b] = await Promise.all([
      owner.client.rpc("create_surf_session_from_discovery", {
        p_footage_search_id: freshDiscovery.data!.id,
        p_beach_id: rincon!.id,
        p_local_surf_date: "2026-10-28",
        p_start_at: "2026-10-28T15:00:00Z",
        p_end_at: "2026-10-28T17:00:00Z",
        p_notes: null,
        p_submit: false,
      }),
      owner.client.rpc("create_surf_session_from_discovery", {
        p_footage_search_id: freshDiscovery.data!.id,
        p_beach_id: rincon!.id,
        p_local_surf_date: "2026-10-28",
        p_start_at: "2026-10-28T15:00:00Z",
        p_end_at: "2026-10-28T17:00:00Z",
        p_notes: null,
        p_submit: true,
      }),
    ]);
    assert.equal(a.error, null, a.error?.message);
    assert.equal(b.error, null, b.error?.message);
    assert.equal(a.data, b.data);

    const sessionsOnDay = await owner.client
      .from("surf_sessions")
      .select("id")
      .eq("surfer_id", owner.userId)
      .eq("local_surf_date", "2026-10-28")
      .eq("beach_id", rincon!.id);
    assert.equal((sessionsOnDay.data ?? []).length, 1);
  });
});
