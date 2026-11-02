/**
 * Authenticated API tests for HERO-19 atomic report triage.
 *
 *   npm run test:moderation-reports
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import {
  createSignedInTestUser,
  createServiceClient,
} from "./lib/supabase-test.ts";

describe("HERO-19 moderation report triage API", () => {
  it("enforces audited triage and rejects unauthorized mutations", async () => {
    const reporter = await createSignedInTestUser({
      label: "hero19-reporter",
      roles: ["surfer"],
    });
    const other = await createSignedInTestUser({
      label: "hero19-other",
      roles: ["surfer"],
    });
    const mod = await createSignedInTestUser({
      label: "hero19-mod",
      roles: ["moderator"],
    });
    const admin = createServiceClient();
    const targetId = randomUUID();

    const inserted = await reporter.client
      .from("moderation_reports")
      .insert({
        reporter_id: reporter.userId,
        target_table: "media_assets",
        target_id: targetId,
        reason: "inappropriate",
        details: "api test",
        status: "open",
      })
      .select("id, status")
      .single();
    assert.equal(inserted.error, null, inserted.error?.message);
    const reportId = inserted.data!.id;

    const otherRead = await other.client
      .from("moderation_reports")
      .select("id")
      .eq("id", reportId);
    assert.equal(otherRead.data?.length ?? 0, 0);

    const directStatus = await mod.client
      .from("moderation_reports")
      .update({ status: "resolved" })
      .eq("id", reportId)
      .select("id");
    assert.ok(
      directStatus.error || (directStatus.data?.length ?? 0) === 0,
      "direct status update must be rejected",
    );

    const tamper = await mod.client
      .from("moderation_reports")
      .update({ reason: "tampered", details: "nope" })
      .eq("id", reportId)
      .select("id");
    assert.ok(
      tamper.error || (tamper.data?.length ?? 0) === 0,
      "provenance overwrite must fail",
    );

    const nonModTriage = await reporter.client.rpc("triage_moderation_report", {
      p_report_id: reportId,
      p_status: "in_review",
      p_notes: "nope",
    });
    assert.ok(nonModTriage.error, "non-moderator triage must fail");

    const before = await admin
      .from("moderation_reports")
      .select("status, reason, reporter_id, target_id")
      .eq("id", reportId)
      .single();
    assert.equal(before.data?.status, "open");

    const triage = await mod.client.rpc("triage_moderation_report", {
      p_report_id: reportId,
      p_status: "in_review",
      p_notes: "atomic triage",
    });
    assert.equal(triage.error, null, triage.error?.message);

    const after = await admin
      .from("moderation_reports")
      .select("status, reason, reporter_id, target_id, details")
      .eq("id", reportId)
      .single();
    assert.equal(after.data?.status, "in_review");
    assert.equal(after.data?.reason, "inappropriate");
    assert.equal(after.data?.reporter_id, reporter.userId);
    assert.equal(after.data?.target_id, targetId);
    assert.equal(after.data?.details, "api test");

    const actions = await admin
      .from("moderation_actions")
      .select("id, action_type, notes, moderator_id")
      .eq("target_table", "moderation_reports")
      .eq("target_id", reportId);
    assert.equal(actions.data?.length, 1);
    assert.equal(actions.data![0]!.action_type, "report_triage");
    assert.equal(actions.data![0]!.moderator_id, mod.userId);

    const replay = await mod.client.rpc("triage_moderation_report", {
      p_report_id: reportId,
      p_status: "in_review",
      p_notes: "replay",
    });
    assert.ok(replay.error, "duplicate status triage must fail");

    const actionsAfterReplay = await admin
      .from("moderation_actions")
      .select("id")
      .eq("target_table", "moderation_reports")
      .eq("target_id", reportId);
    assert.equal(actionsAfterReplay.data?.length, 1);
  });
});
