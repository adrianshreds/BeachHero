#!/usr/bin/env node
/**
 * Offline HERO-5 contract checks for migrations (no live Supabase required).
 * Full RLS runtime tests need `supabase start` + db reset against a project.
 */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(root, "supabase", "migrations");

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exitCode = 1;
}

function ok(message) {
  console.log(`OK: ${message}`);
}

if (!existsSync(migrationsDir)) {
  fail("supabase/migrations missing");
  process.exit(1);
}

const files = readdirSync(migrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .sort();

if (files.length < 3) {
  fail(`expected at least 3 migrations, found ${files.length}`);
} else {
  ok(`${files.length} migration files`);
}

const sql = files
  .map((name) => readFileSync(path.join(migrationsDir, name), "utf8"))
  .join("\n");

const requiredTables = [
  "profiles",
  "user_roles",
  "beaches",
  "surf_sessions",
  "footage_search_requests",
  "surf_drops",
  "media_assets",
  "referral_tokens",
  "footage_candidates",
  "identity_claims",
  "beachhero_connection_ledger",
  "surfhero_monthly_standings",
  "moderation_reports",
];

for (const table of requiredTables) {
  if (!sql.includes(`create table public.${table}`)) {
    fail(`missing create table public.${table}`);
  }
}
ok("required tables declared");

const requiredSnippets = [
  ["purpose = 'surf_hours'", "surf hours purpose constraint"],
  ["purpose = 'media_discovery'", "media discovery purpose constraint"],
  ["enable row level security", "RLS enabled"],
  ["beachhero_ledger_active_unique", "BeachHero idempotency index"],
  ["surf_sessions_no_overlap", "session overlap exclusion"],
  ["media-public", "public media bucket"],
  ["media-private", "private media bucket"],
  ["handle_new_user", "auth profile bootstrap trigger"],
  ["award_beachhero_point_on_claim_approval", "scoring trigger"],
  ["media_public_gallery", "public gallery view"],
];

for (const [needle, label] of requiredSnippets) {
  if (!sql.includes(needle)) {
    fail(`missing ${label} (${needle})`);
  }
}
ok("critical constraints, RLS, storage, and scoring snippets present");

if (/password\s+text/i.test(sql) || /plaintext_password/i.test(sql)) {
  fail("migrations must not store plaintext passwords");
} else {
  ok("no plaintext password columns");
}

if (!existsSync(path.join(root, "supabase", "seed.sql"))) {
  fail("supabase/seed.sql missing");
} else {
  ok("seed.sql present");
}

if (!existsSync(path.join(root, "docs", "SUPABASE.md"))) {
  fail("docs/SUPABASE.md missing");
} else {
  ok("docs/SUPABASE.md present");
}

const accessTest = path.join(root, "supabase", "tests", "rls_access.sql");
if (!existsSync(accessTest)) {
  fail("supabase/tests/rls_access.sql missing");
} else {
  const accessSql = readFileSync(accessTest, "utf8");
  for (const needle of [
    "set local role anon",
    "surfer A should read own session",
    "photographer must not read surfer discovery",
    "moderator should read sessions",
    "without visible_to_surfer",
  ]) {
    if (!accessSql.includes(needle)) {
      fail(`rls_access.sql missing coverage marker: ${needle}`);
    }
  }
  ok("rls_access.sql covers anon/surfer/photographer/moderator private access cases");
}

const negativesTest = path.join(root, "supabase", "tests", "rls_security_negatives.sql");
if (!existsSync(negativesTest)) {
  fail("supabase/tests/rls_security_negatives.sql missing");
} else {
  const negSql = readFileSync(negativesTest, "utf8");
  for (const needle of [
    "surfer must not approve own identity claim",
    "surfer must not insert footage candidates",
    "surfer must not self-mark session eligible",
    "must not read raw BeachHero ledger",
    "must not enumerate referral_tokens",
    "must not self-approve or publish media",
    "needs_review with anomaly flag",
  ]) {
    if (!negSql.includes(needle)) {
      fail(`rls_security_negatives.sql missing coverage marker: ${needle}`);
    }
  }
  ok("rls_security_negatives.sql covers PR #4 escalation cases");
}

const hardening = path.join(
  root,
  "supabase",
  "migrations",
  "20261101172400_security_hardening.sql",
);
if (!existsSync(hardening)) {
  fail("security hardening migration missing");
} else {
  const hardSql = readFileSync(hardening, "utf8");
  for (const needle of [
    "surf_sessions_client_guard",
    "identity_claims_guard",
    "footage_candidates_trusted_insert",
    "resolve_referral_token",
    "media_public_read_approved",
    "drop constraint if exists surf_sessions_duration_cap",
  ]) {
    if (!hardSql.includes(needle)) {
      fail(`security hardening migration missing marker: ${needle}`);
    }
  }
  ok("security hardening migration present");
}

const followup = path.join(
  root,
  "supabase",
  "migrations",
  "20261101172500_followup_review_fixes.sql",
);
if (!existsSync(followup)) {
  fail("follow-up review migration missing");
} else {
  const followSql = readFileSync(followup, "utf8");
  for (const needle of [
    "media_public_trusted_delete",
    "approved media provenance fields are immutable",
    "profiles_public",
    "security_invoker = false",
    "surfhero_public_rankings",
  ]) {
    if (!followSql.includes(needle)) {
      fail(`follow-up review migration missing marker: ${needle}`);
    }
  }
  ok("follow-up review migration present");
}

const followupTest = path.join(root, "supabase", "tests", "rls_followup_regressions.sql");
if (!existsSync(followupTest)) {
  fail("supabase/tests/rls_followup_regressions.sql missing");
} else {
  const followTestSql = readFileSync(followupTest, "utf8");
  for (const needle of [
    "must not overwrite approved media-public object",
    "must not alter approved media provenance",
    "must not directly mark pending media ready",
    "must not read raw profiles rows",
    "must see non-photographer SurfHero ranking rows",
    "must not expose matching_opt_in",
  ]) {
    if (!followTestSql.includes(needle)) {
      fail(`rls_followup_regressions.sql missing coverage marker: ${needle}`);
    }
  }
  ok("rls_followup_regressions.sql covers follow-up review cases");
}

const workflow = path.join(root, ".github", "workflows", "supabase.yml");
if (!existsSync(workflow)) {
  fail(".github/workflows/supabase.yml missing");
} else {
  const wf = readFileSync(workflow, "utf8");
  for (const needle of [
    "supabase db reset",
    "rls_access.sql",
    "rls_security_negatives.sql",
    "rls_followup_regressions.sql",
    "rls_media_ownership.sql",
    "rls_surf_drop_capture_lock.sql",
    "rls_surf_session_manual.sql",
    "surfhero_monthly_rankings.sql",
    "media_galleries_and_footage_inbox.sql",
    "rls_footage_matching.sql",
    "rls_moderation_reports.sql",
    "identity_claims.sql",
    "beachhero_rankings.sql",
    "hero19_takedown_retention.sql",
    "test:surfhero-rankings",
    "test:beachhero-rankings",
    "test:media-galleries",
    "test:footage-matching",
    "test:identity-claims",
    "test:identity-claims-http",
    "test:find-footage",
    "test:invite-http",
    "test:moderation-reports",
    "test:media-takedown",
  ]) {
    if (!wf.includes(needle)) {
      fail(`supabase workflow missing executable RLS step marker: ${needle}`);
    }
  }
  ok("supabase workflow runs migrations and executable RLS tests");
}

const mediaOwnershipTest = path.join(
  root,
  "supabase",
  "tests",
  "rls_media_ownership.sql",
);
if (!existsSync(mediaOwnershipTest)) {
  fail("supabase/tests/rls_media_ownership.sql missing");
} else {
  const mediaSql = readFileSync(mediaOwnershipTest, "utf8");
  for (const needle of [
    "other photographer must not select private media_assets",
    "other photographer must not select foreign media-private object",
    "photographer must not write into another user storage folder",
    "other photographer must not update foreign media_assets",
    "other photographer must not delete foreign media-private object",
    "prepare-without-upload fixture must remain uploading",
    "photographer must not insert media_assets with status ready",
    "photographer must not update uploading media to ready without finalize RPC",
    "photographer must not mutate prepared upload metadata",
    "finalize_media_upload must fail when Storage object is missing",
    "finalize_media_upload must mark media ready after Storage verification",
    "photographer must not overwrite finalized media-private object",
  ]) {
    if (!mediaSql.includes(needle)) {
      fail(`rls_media_ownership.sql missing coverage marker: ${needle}`);
    }
  }
  ok("rls_media_ownership.sql covers cross-photographer private media denial");
}

const finalizeMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261101172800_media_finalize_enforcement.sql",
);
if (!existsSync(finalizeMigration)) {
  fail("media finalize enforcement migration missing");
} else {
  const finalizeSql = readFileSync(finalizeMigration, "utf8");
  for (const needle of [
    "finalize_media_upload",
    "beachhero.finalizing_media_id",
    "prepared upload metadata is immutable",
    "storage object missing",
  ]) {
    if (!finalizeSql.includes(needle)) {
      fail(`media finalize migration missing marker: ${needle}`);
    }
  }
  ok("media finalize enforcement migration present");
}

const captureLockMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261101172900_surf_drop_capture_lock.sql",
);
if (!existsSync(captureLockMigration)) {
  fail("surf drop capture lock migration missing");
} else {
  const lockSql = readFileSync(captureLockMigration, "utf8");
  for (const needle of [
    "surf_drops_capture_lock_guard",
    "surf_drop_capture_is_locked",
    "capture provenance is locked",
  ]) {
    if (!lockSql.includes(needle)) {
      fail(`surf drop capture lock migration missing marker: ${needle}`);
    }
  }
  ok("surf drop capture lock migration present");
}

const captureLockTest = path.join(
  root,
  "supabase",
  "tests",
  "rls_surf_drop_capture_lock.sql",
);
if (!existsSync(captureLockTest)) {
  fail("rls_surf_drop_capture_lock.sql missing");
} else {
  const lockTestSql = readFileSync(captureLockTest, "utf8");
  for (const needle of [
    "photographer should update unlocked Surf Drop capture window",
    "photographer should still update title on locked Surf Drop",
    "photographer must not change locked Surf Drop capture_local_date",
    "photographer must not change locked Surf Drop capture window",
    "photographer must not detach ready public media from Surf Drop",
    "photographer must not rewrite capture times on ready public media",
    "photographer must not hard-delete ready public media",
    "photographer should delete incomplete uploading media reservation",
    "Surf Drop must stay locked after media detach/delete bypass attempts",
    "public-review media must stamp surf_drops.capture_locked_at",
    "Surf Drop must stay locked after public-to-private media toggle",
    "photographer must not change capture window after public-to-private bypass",
    "photographer should still update title after sticky capture lock",
  ]) {
    if (!lockTestSql.includes(needle)) {
      fail(`rls_surf_drop_capture_lock.sql missing coverage marker: ${needle}`);
    }
  }
  ok("rls_surf_drop_capture_lock.sql covers capture provenance lock");
}

const stickyLockMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261101173100_surf_drop_capture_lock_sticky.sql",
);
if (!existsSync(stickyLockMigration)) {
  fail("surf drop sticky capture lock migration missing");
} else {
  const stickySql = readFileSync(stickyLockMigration, "utf8");
  for (const needle of [
    "capture_locked_at",
    "media_assets_mark_drop_capture_locked",
    "new.capture_locked_at := old.capture_locked_at",
  ]) {
    if (!stickySql.includes(needle)) {
      fail(`surf drop sticky lock migration missing marker: ${needle}`);
    }
  }
  ok("surf drop sticky capture lock migration present");
}

const readyProvenanceMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261101173000_media_ready_provenance_lock.sql",
);
if (!existsSync(readyProvenanceMigration)) {
  fail("media ready provenance lock migration missing");
} else {
  const readySql = readFileSync(readyProvenanceMigration, "utf8");
  for (const needle of [
    "status = 'uploading'",
    "ready or reviewed media capture provenance is immutable",
    "surf_drop_id is distinct from old.surf_drop_id",
  ]) {
    if (!readySql.includes(needle)) {
      fail(`media ready provenance migration missing marker: ${needle}`);
    }
  }
  ok("media ready provenance lock migration present");
}

const sessionManualMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261101173200_surf_session_manual_logging.sql",
);
if (!existsSync(sessionManualMigration)) {
  fail("surf session manual logging migration missing");
} else {
  const sessionSql = readFileSync(sessionManualMigration, "utf8");
  for (const needle of [
    "surf_sessions_beach_local_date_guard",
    "surf_sessions_write_audit",
    "link_discovery_to_surf_session",
  ]) {
    if (!sessionSql.includes(needle)) {
      fail(`surf session manual logging migration missing marker: ${needle}`);
    }
  }
  ok("surf session manual logging migration present");
}

const discoveryLinkMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261101173300_discovery_surf_session_link_integrity.sql",
);
if (!existsSync(discoveryLinkMigration)) {
  fail("discovery surf session link integrity migration missing");
} else {
  const linkSql = readFileSync(discoveryLinkMigration, "utf8");
  for (const needle of [
    "footage_search_surf_session_link_guard",
    "attach_surf_session_to_discovery",
    "for update",
    "cannot rebind or clear",
  ]) {
    if (!linkSql.toLowerCase().includes(needle.toLowerCase())) {
      fail(`discovery link integrity migration missing marker: ${needle}`);
    }
  }
  ok("discovery surf session link integrity migration present");
}

const discoveryLifetimeMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261101173400_discovery_link_lifetime_integrity.sql",
);
if (!existsSync(discoveryLifetimeMigration)) {
  fail("discovery link lifetime integrity migration missing");
} else {
  const lifeSql = readFileSync(discoveryLifetimeMigration, "utf8");
  for (const needle of [
    "surf_sessions_discovery_link_guard",
    "surf_sessions_clear_discovery_links_on_delete",
    "correct_linked_discovery_session",
    "create_surf_session_from_discovery",
    "while linked to a discovery request",
  ]) {
    if (!lifeSql.includes(needle)) {
      fail(`discovery lifetime integrity migration missing marker: ${needle}`);
    }
  }
  ok("discovery link lifetime integrity migration present");
}

const sessionManualTest = path.join(
  root,
  "supabase",
  "tests",
  "rls_surf_session_manual.sql",
);
if (!existsSync(sessionManualTest)) {
  fail("rls_surf_session_manual.sql missing");
} else {
  const sessionTestSql = readFileSync(sessionManualTest, "utf8");
  for (const needle of [
    "creating a draft must write draft_created audit event",
    "surfer must not self-mark session eligible",
    "overlapping submitted sessions must be rejected",
    "other surfer must not read private sessions",
    "link_discovery_to_surf_session should create a draft session",
    "owner must not rebind an already-linked discovery request",
    "attach must reject mismatched beach/date between discovery and session",
    "other surfer must not link a foreign discovery request",
    "linked discovery beach/date drift must be rejected",
    "linked surf session beach/date drift must be rejected",
    "deleting linked draft must clear discovery surf_session_id",
    "correct_linked_discovery_session must keep beach/date aligned",
  ]) {
    if (!sessionTestSql.includes(needle)) {
      fail(`rls_surf_session_manual.sql missing coverage marker: ${needle}`);
    }
  }
  ok("rls_surf_session_manual.sql covers manual session logging");
}

const confirmationMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261101173500_surf_session_confirmation_eligibility.sql",
);
if (!existsSync(confirmationMigration)) {
  fail("surf session confirmation/eligibility migration missing");
} else {
  const confSql = readFileSync(confirmationMigration, "utf8");
  for (const needle of [
    "confirm_surf_session",
    "review_surf_session_eligibility",
    "reported_surf_minutes",
    "eligible_minutes",
    "beachhero.confirming_surf_session",
    "beachhero.reviewing_surf_session",
    "only surfer-confirmed (yes) sessions may be marked eligible",
  ]) {
    if (!confSql.includes(needle)) {
      fail(`confirmation/eligibility migration missing marker: ${needle}`);
    }
  }
  ok("surf session confirmation/eligibility migration present");
}

const confirmationTest = path.join(
  root,
  "supabase",
  "tests",
  "rls_surf_session_confirmation.sql",
);
if (!existsSync(confirmationTest)) {
  fail("rls_surf_session_confirmation.sql missing");
} else {
  const confTestSql = readFileSync(confirmationTest, "utf8");
  for (const needle of [
    "yes confirmation must submit with zero eligible minutes",
    "surfer must not self-approve eligibility or set eligible minutes",
    "no confirmation must reject with zero eligible minutes",
    "skipped confirmation must keep a private draft",
    "other surfer must not read private sessions",
    "surfer must not call moderator eligibility review",
    "moderator approve must freeze reported minutes as eligible",
    "surfer must not change reviewed session evidence",
    "moderator must not mark surfer-denied sessions eligible",
    "unusually long sessions require review notes before eligibility",
  ]) {
    if (!confTestSql.includes(needle)) {
      fail(`rls_surf_session_confirmation.sql missing coverage marker: ${needle}`);
    }
  }
  ok("rls_surf_session_confirmation.sql covers confirmation + eligibility");
}

const confirmationFreshnessMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261101173600_surf_session_confirmation_freshness_review_gate.sql",
);
if (!existsSync(confirmationFreshnessMigration)) {
  fail("surf session confirmation freshness / review gate migration missing");
} else {
  const freshSql = readFileSync(confirmationFreshnessMigration, "utf8");
  for (const needle of [
    "confirmed_start_at",
    "confirmation_invalidated",
    "moderators must use review_surf_session_eligibility",
    "session evidence no longer matches the surfer confirmation",
    "surf_sessions_eligible_minutes_match",
    "only submitted, needs_review, or corrected confirmed sessions may be marked eligible",
  ]) {
    if (!freshSql.includes(needle)) {
      fail(`confirmation freshness migration missing marker: ${needle}`);
    }
  }
  ok("surf session confirmation freshness / review gate migration present");
}

const confirmationTestFresh = path.join(
  root,
  "supabase",
  "tests",
  "rls_surf_session_confirmation.sql",
);
if (existsSync(confirmationTestFresh)) {
  const confTestSql = readFileSync(confirmationTestFresh, "utf8");
  for (const needle of [
    "evidence edits after Yes must invalidate confirmation back to draft/pending",
    "moderator must not approve draft/stale confirmation sessions",
    "moderator must not directly set eligible status or eligible minutes",
    "reconfirmation after correction must restore submitted Yes",
  ]) {
    if (!confTestSql.includes(needle)) {
      fail(`rls_surf_session_confirmation.sql missing freshness marker: ${needle}`);
    }
  }
  ok("rls_surf_session_confirmation.sql covers confirmation freshness + review gate");
}

const reconfirmMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261101173700_surf_session_reconfirm_after_mod_correct.sql",
);
if (!existsSync(reconfirmMigration)) {
  fail("surf session reconfirm-after-mod-correct migration missing");
} else {
  const reSql = readFileSync(reconfirmMigration, "utf8");
  for (const needle of [
    "eligible decisions cannot change surfing times",
    "moderator-corrected sessions require confirm_surf_session",
    "confirmation = 'pending'",
    "Surfer confirmation RPC (including dual-role",
    "eligibility_corrected",
  ]) {
    if (!reSql.includes(needle)) {
      fail(`reconfirm-after-mod-correct migration missing marker: ${needle}`);
    }
  }
  ok("surf session reconfirm-after-mod-correct migration present");
}

const reconfirmTest = path.join(
  root,
  "supabase",
  "tests",
  "rls_surf_session_confirmation.sql",
);
if (existsSync(reconfirmTest)) {
  const reTestSql = readFileSync(reconfirmTest, "utf8");
  for (const needle of [
    "eligible decisions must not change surfing times",
    "corrected sessions must not become eligible without surfer reconfirmation",
    "surfer reconfirm after correction must restore submitted Yes",
    "dual-role owner must be able to confirm their own session",
    "dual-role owner must not directly forge eligible minutes",
  ]) {
    if (!reTestSql.includes(needle)) {
      fail(`rls_surf_session_confirmation.sql missing reconfirm marker: ${needle}`);
    }
  }
  ok("rls_surf_session_confirmation.sql covers reconfirm + dual-role");
}

const noSelfReviewMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261101173800_surf_session_no_self_review.sql",
);
if (!existsSync(noSelfReviewMigration)) {
  fail("surf session no-self-review migration missing");
} else {
  const nsrSql = readFileSync(noSelfReviewMigration, "utf8");
  for (const needle of [
    "moderators cannot review their own surf sessions",
    "review_surf_session_eligibility",
    "No self-review",
  ]) {
    if (!nsrSql.includes(needle)) {
      fail(`no-self-review migration missing marker: ${needle}`);
    }
  }
  ok("surf session no-self-review migration present");
}

const noSelfReviewTest = path.join(
  root,
  "supabase",
  "tests",
  "rls_surf_session_confirmation.sql",
);
if (existsSync(noSelfReviewTest)) {
  const nsrTest = readFileSync(noSelfReviewTest, "utf8");
  for (const needle of [
    "dual-role owner must not self-review eligibility",
    "dual-role owner must not self-review rejection",
    "failed self-review must leave session submitted with zero eligible minutes",
    "different moderator must be able to approve dual-role owner sessions",
  ]) {
    if (!nsrTest.includes(needle)) {
      fail(`rls_surf_session_confirmation.sql missing no-self-review marker: ${needle}`);
    }
  }
  ok("rls_surf_session_confirmation.sql covers no-self-review");
}

const displayNameMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261101172600_display_name_opt_in.sql",
);
if (!existsSync(displayNameMigration)) {
  fail("display name opt-in migration missing");
} else {
  const sql = readFileSync(displayNameMigration, "utf8");
  for (const needle of [
    "never publish email-local-part",
    "BeachHero member",
    "split_part(coalesce(u.email",
  ]) {
    if (!sql.includes(needle)) {
      fail(`display name migration missing marker: ${needle}`);
    }
  }
  ok("display name opt-in migration present");
}

const surfheroRankingsMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261101173900_surfhero_monthly_rankings.sql",
);
if (!existsSync(surfheroRankingsMigration)) {
  fail("SurfHero monthly rankings migration missing");
} else {
  const rankSql = readFileSync(surfheroRankingsMigration, "utf8");
  for (const needle of [
    "surfhero_session_month_minutes",
    "refresh_surfhero_standings_for_beach_month",
    "close_surfhero_month",
    "surfhero_public_rankings",
    "surfhero_public_archives",
    "surfhero_public_winners",
    "earliest_reviewed_at",
    "tied_with_previous",
    "Late corrections update live standings only",
  ]) {
    if (!rankSql.includes(needle)) {
      fail(`SurfHero rankings migration missing marker: ${needle}`);
    }
  }
  ok("SurfHero monthly rankings migration present");
}

const surfheroRankingsTest = path.join(
  root,
  "supabase",
  "tests",
  "surfhero_monthly_rankings.sql",
);
if (!existsSync(surfheroRankingsTest)) {
  fail("surfhero_monthly_rankings.sql missing");
} else {
  const rankTest = readFileSync(surfheroRankingsTest, "utf8");
  for (const needle of [
    "DST-safe month split must preserve eligible minutes",
    "January slice of cross-month session expected 120",
    "empty leaderboards must stay empty",
    "C should be tied at rank 2",
    "ordinary users must not insert standings",
    "archived winners must stay frozen after late corrections",
    "cannot archive a beach-local month before it has ended",
    "overlapping ranking sessions must be rejected",
    "public SurfHero views must not expose private identifiers",
    "anon must not read surfhero_month_closures.closed_by/notes",
    "ordinary authenticated users must not read closure closed_by/notes",
    "ordinary clients must not execute surfhero_session_month_minutes",
  ]) {
    if (!rankTest.includes(needle)) {
      fail(`surfhero_monthly_rankings.sql missing coverage marker: ${needle}`);
    }
  }
  ok("surfhero_monthly_rankings.sql covers ranking calculation + archives");
}

const surfheroHardeningMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261101215500_surfhero_rankings_security_hardening.sql",
);
if (!existsSync(surfheroHardeningMigration)) {
  fail("SurfHero rankings security hardening migration missing");
} else {
  const hardSql = readFileSync(surfheroHardeningMigration, "utf8");
  for (const needle of [
    "surfhero_public_month_closures",
    "grant select (beach_id, month_start, closed_at)",
    "pg_advisory_xact_lock",
    "refresh_surfhero_standings_months",
    "sort_key",
    "revoke all on function public.surfhero_session_month_minutes",
  ]) {
    if (!hardSql.includes(needle)) {
      fail(`SurfHero hardening migration missing marker: ${needle}`);
    }
  }
  ok("SurfHero rankings security hardening migration present");
}

const beachheroRankingsMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261103200000_beachhero_monthly_rankings.sql",
);
if (!existsSync(beachheroRankingsMigration)) {
  fail("BeachHero monthly rankings migration missing");
} else {
  const bhSql = readFileSync(beachheroRankingsMigration, "utf8");
  for (const needle of [
    "capture_local_date",
    "close_beachhero_month",
    "beachhero_public_rankings",
    "beachhero_public_archives",
    "beachhero_public_winners",
    "beachhero_public_month_closures",
    "beachhero_own_connection_points",
    "tied_with_previous",
    "sort_key",
    "grant select (month_start, closed_at)",
    "Late reversals/corrections update",
  ]) {
    if (!bhSql.includes(needle)) {
      fail(`BeachHero rankings migration missing marker: ${needle}`);
    }
  }
  ok("BeachHero monthly rankings migration present");
}

const beachheroLedgerHardeningMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261103210000_beachhero_ledger_write_hardening.sql",
);
if (!existsSync(beachheroLedgerHardeningMigration)) {
  fail("BeachHero ledger write hardening migration missing");
} else {
  const ledgerSql = readFileSync(beachheroLedgerHardeningMigration, "utf8");
  for (const needle of [
    "drop policy if exists beachhero_ledger_moderator_write",
    "revoke all on public.beachhero_connection_ledger",
    "grant select on public.beachhero_connection_ledger to authenticated",
    "award_beachhero_point_on_claim_approval",
    "SECURITY DEFINER",
    "search_path = public",
    "Manual moderator ledger corrections beyond claim transitions are a follow-up",
  ]) {
    if (!ledgerSql.includes(needle)) {
      fail(`BeachHero ledger hardening migration missing marker: ${needle}`);
    }
  }
  ok("BeachHero ledger write hardening migration present");
}

const beachheroRankingsTest = path.join(
  root,
  "supabase",
  "tests",
  "beachhero_rankings.sql",
);
if (!existsSync(beachheroRankingsTest)) {
  fail("beachhero_rankings.sql missing");
} else {
  const bhTest = readFileSync(beachheroRankingsTest, "utf8");
  for (const needle of [
    "duplicate same-day media must not double-score",
    "second surfer same photographer/date/beach must score independently",
    "duplicate second-surfer same-day media must not double-score",
    "second photographer same surfer/date/beach must score independently",
    "duplicate second-photographer same-day media must not double-score",
    "second beach same surfer/photographer/date must score independently",
    "duplicate second-beach same-day media must not double-score",
    "Photo A September boundary point expected 1",
    "Photos B and C should share rank 2",
    "exactly one of the tied photographers should be marked tied_with_previous",
    "a moderator with points in the month must not close it",
    "empty leaderboards must stay empty",
    "ordinary users must not insert ledger rows",
    "ordinary users must not update ledger rows",
    "ordinary users must not delete ledger rows",
    "moderators must not insert ledger rows",
    "moderators must not update ledger rows",
    "moderators must not delete ledger rows",
    "beachhero_ledger_moderator_write must be dropped",
    "authenticated raw",
    "verification rollback must drop live August points",
    "retry idempotency",
    "archived winners must stay frozen after late corrections",
    "cannot archive a BeachHero month before it has ended",
    "anon must not read beachhero_month_closures.closed_by/notes",
    "other photographer must not read private ledger detail",
    "ordinary clients must not execute beachhero_ranked_standings",
    "public BeachHero views must not expose private identifiers",
    "rollback;",
  ]) {
    if (!bhTest.includes(needle)) {
      fail(`beachhero_rankings.sql missing coverage marker: ${needle}`);
    }
  }
  ok("beachhero_rankings.sql covers ranking calculation + archives");
}

const mediaGalleriesMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261102124000_media_galleries_and_footage_inbox.sql",
);
if (!existsSync(mediaGalleriesMigration)) {
  fail("HERO-15 media galleries migration missing");
} else {
  const gallerySql = readFileSync(mediaGalleriesMigration, "utf8");
  for (const needle of [
    "media_public_gallery",
    "footage_inbox",
    "submit_media_report",
    "visible_to_surfer",
    "security_invoker = false",
  ]) {
    if (!gallerySql.includes(needle)) {
      fail(`HERO-15 galleries migration missing marker: ${needle}`);
    }
  }
  ok("HERO-15 media galleries + footage inbox migration present");
}

const mediaGalleriesPrivacyMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261102143000_hero15_gallery_privacy_revocation.sql",
);
if (!existsSync(mediaGalleriesPrivacyMigration)) {
  fail("HERO-15 gallery privacy/revocation migration missing");
} else {
  const privacySql = readFileSync(mediaGalleriesPrivacyMigration, "utf8");
  for (const needle of [
    "resolve_footage_preview_media",
    "media_assets_public_takedown",
    "No photographer IDs, Storage paths",
    ".revoked-",
  ]) {
    if (!privacySql.includes(needle)) {
      fail(`HERO-15 privacy/revocation migration missing marker: ${needle}`);
    }
  }
  ok("HERO-15 gallery privacy + revocation migration present");
}

const mediaGalleriesServerOnlyMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261102160000_hero15_server_only_storage_resolvers.sql",
);
if (!existsSync(mediaGalleriesServerOnlyMigration)) {
  fail("HERO-15 server-only storage resolver migration missing");
} else {
  const serverSql = readFileSync(mediaGalleriesServerOnlyMigration, "utf8");
  for (const needle of [
    "revoke all on function public.resolve_public_gallery_storage",
    "revoke all on function public.resolve_footage_preview_media",
    "grant execute on function public.resolve_public_gallery_storage(uuid) to service_role",
    "grant execute on function public.resolve_footage_preview_media(uuid) to service_role",
    "media_assets_public_reapproval_guard",
    "cannot approve public gallery media without an existing Storage object",
  ]) {
    if (!serverSql.includes(needle)) {
      fail(`HERO-15 server-only storage migration missing marker: ${needle}`);
    }
  }
  ok("HERO-15 server-only storage resolver + reapproval migration present");
}

const mediaGalleriesTest = path.join(
  root,
  "supabase",
  "tests",
  "media_galleries_and_footage_inbox.sql",
);
if (!existsSync(mediaGalleriesTest)) {
  fail("media_galleries_and_footage_inbox.sql missing");
} else {
  const galleryTest = readFileSync(mediaGalleriesTest, "utf8");
  for (const needle of [
    "anon must see approved public gallery media",
    "anon must not see private media in gallery",
    "media_public_gallery must not expose photographer_id/storage paths/uploaded_at",
    "footage_inbox must not expose internal linkage or storage fields",
    "pending_auth must not advertise preview_available",
    "visible_to_surfer must set preview_available",
    "authenticated must not execute resolve_footage_preview_media",
    "authenticated must not execute resolve_public_gallery_storage",
    "anon must not execute resolve_public_gallery_storage",
    "cross-surfer must not see another surfer inbox candidate",
    "withdrawn candidate must not advertise preview_available",
    "takedown must keep the media-public Storage object path (no SQL rename)",
    "takedown must not create a .revoked-* Storage rename marker",
    "surfer A must not see surfer B candidates",
    "unauthorized report must fail",
    "removed media must leave public gallery",
    "reapproval without Storage object must fail",
    "reapproval with replacement Storage object must succeed",
  ]) {
    if (!galleryTest.includes(needle)) {
      fail(
        `media_galleries_and_footage_inbox.sql missing coverage marker: ${needle}`,
      );
    }
  }
  ok("media_galleries_and_footage_inbox.sql covers gallery + inbox privacy");
}

const moderationReportsTest = path.join(
  root,
  "supabase",
  "tests",
  "rls_moderation_reports.sql",
);
if (!existsSync(moderationReportsTest)) {
  fail("rls_moderation_reports.sql missing");
} else {
  const modSql = readFileSync(moderationReportsTest, "utf8");
  for (const needle of [
    "reporter should read own report",
    "other user must not read foreign reports",
    "non-moderator must not update report status",
    "anon must not read moderation_reports",
    "direct moderator status update must fail",
    "moderator must not overwrite report reason",
    "moderator must not rebind reporter/target",
    "authorized triage must create exactly one audit entry",
    "duplicate triage status must fail",
    "non-moderator must not triage reports",
    "non-moderator must not insert moderation_actions",
  ]) {
    if (!modSql.includes(needle)) {
      fail(`rls_moderation_reports.sql missing coverage marker: ${needle}`);
    }
  }
  ok("rls_moderation_reports.sql covers report privacy + triage");
}

const moderationTriageMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261102150000_moderation_report_atomic_triage.sql",
);
if (!existsSync(moderationTriageMigration)) {
  fail("HERO-19 atomic triage migration missing");
} else {
  const triageSql = readFileSync(moderationTriageMigration, "utf8");
  for (const needle of [
    "triage_moderation_report",
    "moderation_reports_guard",
    "beachhero.triaging_report",
    "provenance fields are immutable",
    "report status may only change via triage_moderation_report",
  ]) {
    if (!triageSql.includes(needle)) {
      fail(`HERO-19 atomic triage migration missing marker: ${needle}`);
    }
  }
  ok("HERO-19 atomic triage migration present");
}

const footageMatchingMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261102170000_hero16_privacy_safe_historical_matching.sql",
);
if (!existsSync(footageMatchingMigration)) {
  fail("HERO-16 privacy-safe historical matching migration missing");
} else {
  const matchSql = readFileSync(footageMatchingMigration, "utf8");
  for (const needle of [
    "match_footage_search_request",
    "pending_auth",
    "beach_time_overlap",
    "matching_opt_in",
    "withdraw_footage_candidates_for_search",
    "withdraw_footage_candidates_for_surfer",
    "grant execute on function public.match_footage_search_request(uuid, integer) to service_role",
    "Half-open overlap",
  ]) {
    if (!matchSql.includes(needle)) {
      fail(`HERO-16 matching migration missing marker: ${needle}`);
    }
  }
  ok("HERO-16 privacy-safe historical matching migration present");
}

const footageMatchingTest = path.join(
  root,
  "supabase",
  "tests",
  "rls_footage_matching.sql",
);
if (!existsSync(footageMatchingTest)) {
  fail("rls_footage_matching.sql missing");
} else {
  const matchTest = readFileSync(footageMatchingTest, "utf8");
  for (const needle of [
    "anon must not execute match_footage_search_request",
    "authenticated must not execute match_footage_search_request",
    "consented same-beach overlap must insert exactly one pending candidate",
    "adjacent/wrong-beach/not-ready/removed media must not match",
    "rerun must not duplicate candidates",
    "matching opt-out must withdraw existing candidates",
    "cancelled discovery must not match",
    "rerun must not revive withdrawn candidates",
    "surfer A must not read surfer B candidates",
    "photographer must not read discovery request rows",
    "photographer must not SELECT raw footage_candidates rows",
    "footage_share_queue must not expose surfer_id/search_request_id/match_basis/created_at",
    "anon must not enumerate footage_candidates",
    "media removal must withdraw authorized candidates",
    "removed Surf Drop must withdraw linked candidates",
    "cancellation must withdraw previously authorized candidates",
    "photographer must not reauthorize after consent cancellation",
    "capture window edit must withdraw previously authorized candidates",
    "discovery time edit must withdraw previously authorized candidates",
    "matching must not write surfhero_monthly_standings",
    "SurfHero-only sessions must not produce footage candidates",
  ]) {
    if (!matchTest.includes(needle)) {
      fail(`rls_footage_matching.sql missing coverage marker: ${needle}`);
    }
  }
  ok("rls_footage_matching.sql covers privacy-safe matching");
}

const footageMatchingPrivacyMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261102180000_hero16_candidate_privacy_reconcile.sql",
);
if (!existsSync(footageMatchingPrivacyMigration)) {
  fail("HERO-16 candidate privacy/reconcile migration missing");
} else {
  const privacySql = readFileSync(footageMatchingPrivacyMigration, "utf8");
  for (const needle of [
    "withdrawn candidates cannot be reauthorized",
    "cannot authorize candidate without live matching consent",
    "footage_share_queue",
    "authorize_footage_candidate",
    "footage_candidate_share_allowed",
    "approx_start_at",
    "capture_start_at",
  ]) {
    if (!privacySql.includes(needle)) {
      fail(`HERO-16 privacy/reconcile migration missing marker: ${needle}`);
    }
  }
  ok("HERO-16 candidate privacy + provenance reconcile migration present");
}

const mediaPathPrivacyMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261102190000_hero16_media_path_and_consent_oracle.sql",
);
if (!existsSync(mediaPathPrivacyMigration)) {
  fail("HERO-16 media path / consent oracle migration missing");
} else {
  const pathSql = readFileSync(mediaPathPrivacyMigration, "utf8");
  for (const needle of [
    "media_assets_owner_select",
    "photographer_id = auth.uid()",
    "public.is_moderator()",
    "revoke all on function public.footage_candidate_share_allowed(uuid, uuid)",
    "grant execute on function public.footage_candidate_share_allowed(uuid, uuid)",
    "to service_role",
    "preview_available",
    "matching_opt_in is true",
    "media_discovery",
  ]) {
    if (!pathSql.includes(needle)) {
      fail(`HERO-16 media path privacy migration missing marker: ${needle}`);
    }
  }
  ok("HERO-16 media path privacy + consent oracle lock migration present");
}

const rlsAccessSql = path.join(root, "supabase", "tests", "rls_access.sql");
if (!existsSync(rlsAccessSql)) {
  fail("rls_access.sql missing");
} else {
  const accessSql = readFileSync(rlsAccessSql, "utf8");
  for (const needle of [
    "anon must not read media_assets rows (use media_public_gallery)",
    "authorized surfer must not SELECT media_assets (Storage paths / provenance)",
    "authorized surfer should see preview_available via footage_inbox",
  ]) {
    if (!accessSql.includes(needle)) {
      fail(`rls_access.sql missing coverage marker: ${needle}`);
    }
  }
  ok("rls_access.sql covers media_assets path denial + inbox preview");
}

const rlsNegativesSql = path.join(
  root,
  "supabase",
  "tests",
  "rls_security_negatives.sql",
);
if (!existsSync(rlsNegativesSql)) {
  fail("rls_security_negatives.sql missing");
} else {
  const negSql = readFileSync(rlsNegativesSql, "utf8");
  for (const needle of [
    "authorized surfer must not SELECT media_assets Storage paths",
    "authenticated must not execute footage_candidate_share_allowed",
    "authorize must still unlock footage_inbox preview_available",
  ]) {
    if (!negSql.includes(needle)) {
      fail(`rls_security_negatives.sql missing coverage marker: ${needle}`);
    }
  }
  ok("rls_security_negatives.sql covers path + consent oracle denials");
}

const hero24ReferralMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261103100000_hero24_referral_resolve_service_role.sql",
);
if (!existsSync(hero24ReferralMigration)) {
  fail("HERO-24 referral resolve service_role migration missing");
} else {
  const hero24Sql = readFileSync(hero24ReferralMigration, "utf8");
  for (const needle of [
    "drop function if exists public.resolve_referral_token(text)",
    "resolve_referral_token",
    "referral_token_id",
    "to authenticated, service_role",
  ]) {
    if (!hero24Sql.includes(needle)) {
      fail(`HERO-24 referral migration missing marker: ${needle}`);
    }
  }
  ok("HERO-24 referral resolve service_role migration present");
}

const hero24WithdrawMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261103100100_hero24_trusted_candidate_withdrawal.sql",
);
if (!existsSync(hero24WithdrawMigration)) {
  fail("HERO-24 trusted candidate withdrawal migration missing");
} else {
  const withdrawSql = readFileSync(hero24WithdrawMigration, "utf8");
  for (const needle of [
    "beachhero.withdrawing_candidate",
    "withdraw_footage_candidates_for_search",
    "footage_candidates_guard",
  ]) {
    if (!withdrawSql.includes(needle)) {
      fail(`HERO-24 withdrawal migration missing marker: ${needle}`);
    }
  }
  ok("HERO-24 trusted candidate withdrawal migration present");
}

const hero19TakedownMigration = path.join(
  root,
  "supabase",
  "migrations",
  "20261104090000_hero19_takedown_retention.sql",
);
if (!existsSync(hero19TakedownMigration)) {
  fail("HERO-19 takedown/retention migration missing");
} else {
  const tdSql = readFileSync(hero19TakedownMigration, "utf8");
  for (const needle of [
    "media_takedown_events",
    "take_down_media_asset",
    "withdraw_own_media_asset",
    "begin_media_reinstatement",
    "complete_media_reinstatement",
    "list_pending_media_reinstatements",
    "record_media_quarantine",
    "list_pending_media_quarantine",
    "legacy_revoked_object_cleanups",
    "discover_legacy_revoked_object_cleanups",
    "list_legacy_revoked_metadata_for_reconcile",
    "realign_legacy_revoked_storage_metadata",
    "complete_legacy_revoked_object_cleanup",
    "media_storage_path_is_live",
    "legacy_takedown",
    "reinstate_status",
    "restoring",
    "media_takedown_appeal_days",
    "moderators cannot take down their own media",
    "moderators cannot reinstate their own media",
    "list_revoked_media_due_for_purge",
    "complete_revoked_media_purge",
    "beachhero.taking_down_media",
    "beachhero.reinstating_media",
    "beachhero.withdrawing_media",
    "media_public_read_approved",
    "media_private_owner_read",
    "quarantine_status",
    "owner_withdrawal",
    "Storage API",
    "Does not rename Storage objects",
    "claim_media_storage_op",
    "validate_media_storage_lease",
    "abandon_stale_media_reinstatement",
    "storage_lease_token",
    "media_storage_op",
    "quarantine must complete before reinstatement",
    "clock_timestamp()",
    "media_private_photographer_write",
    "media_public_trusted_write",
    "removed media cannot change storage_bucket, storage_path, or visibility",
    "TEST FIXTURE ONLY",
    "revoke all on function public.record_media_quarantine(uuid, text, text, uuid) from anon, authenticated",
    "revoke all on function public.complete_media_reinstatement(uuid, uuid) from anon, authenticated",
    "revoke all on function public.complete_revoked_media_purge(uuid, uuid) from anon, authenticated",
    "revoke all on function public.claim_media_storage_op(uuid, public.media_storage_op, integer) from anon, authenticated",
    "HERO-25",
  ]) {
    if (!tdSql.includes(needle)) {
      fail(`HERO-19 takedown/retention migration missing marker: ${needle}`);
    }
  }
  if (/(^|\n)\s*delete\s+from\s+storage\.objects/i.test(tdSql)) {
    fail(
      "HERO-19 takedown/retention migration must not DELETE storage.objects (use Storage API)",
    );
  }
  if (tdSql.includes("storage.allow_delete_query")) {
    fail(
      "HERO-19 takedown/retention migration must not use storage.allow_delete_query for purge",
    );
  }
  if (tdSql.includes("purge_expired_revoked_media_storage")) {
    fail(
      "HERO-19 must not ship SQL purge_expired_revoked_media_storage (ops Storage API only)",
    );
  }
  // take_down / reinstate must not SQL-rename storage.objects (backend divergence).
  const takeDownFn = tdSql.slice(
    tdSql.indexOf("create or replace function public.take_down_media_asset"),
    tdSql.indexOf("create or replace function public.begin_media_reinstatement"),
  );
  const reinstateFn = tdSql.slice(
    tdSql.indexOf("create or replace function public.begin_media_reinstatement"),
    tdSql.indexOf("create or replace function public.list_revoked_media_due_for_purge"),
  );
  if (/update\s+storage\.objects/i.test(takeDownFn)) {
    fail("take_down_media_asset must not UPDATE storage.objects (no SQL rename)");
  }
  if (/update\s+storage\.objects/i.test(reinstateFn)) {
    fail("begin/complete media reinstatement must not UPDATE storage.objects (no SQL rename)");
  }
  ok("HERO-19 takedown + retention migration present");
}

const hero19TakedownTest = path.join(
  root,
  "supabase",
  "tests",
  "hero19_takedown_retention.sql",
);
if (!existsSync(hero19TakedownTest)) {
  fail("hero19_takedown_retention.sql missing");
} else {
  const tdTest = readFileSync(hero19TakedownTest, "utf8");
  for (const needle of [
    "non-moderator must not take down media",
    "moderator must not take down their own upload",
    "direct moderator removed update must fail",
    "takedown must set moderation_status=removed",
    "taken-down media must leave public gallery",
    "takedown must keep the original Storage path (no SQL rename)",
    "takedown must not create a .revoked-* Storage rename marker",
    "anon Storage RLS must deny taken-down public object",
    "owner Storage RLS must deny taken-down public object",
    "moderator Storage RLS must deny taken-down public object",
    "owner Storage RLS must deny taken-down private object",
    "takedown event must record the real original Storage path",
    "takedown must create an active audit event",
    "media_takedown_events must not store content columns",
    "taken-down private media must clear preview_available",
    "private takedown must keep the original Storage path (no SQL rename)",
    "takedown must leave quarantine_status=pending",
    "begin_media_reinstatement must set reinstate_status=restoring",
    "takedown must record deterministic quarantine path before Storage",
    "reinstate must restore previous moderation_status",
    "reinstate must restore public gallery membership",
    "purge listing must include expired revoked events with Storage paths",
    "purge listing must never include active/non-revoked Storage paths",
    "purge must delete revoked Storage bytes/metadata via Storage API only",
    "purge must keep minimal audit row without retained paths",
    "complete_revoked_media_purge must not delete active Storage objects",
    "reinstatement must be denied after purge",
    "authenticated clients must not list purge candidates",
    "authenticated clients must not purge revoked media",
    "anon must not read media_takedown_events",
    "complete_revoked_media_purge must finalize the exact deleted event",
    "owner withdrawal must set status=removed",
    "owner withdrawal must create owner_withdrawal event",
    "direct owner status=removed update must fail",
    "public takedown trigger must not SQL-rename",
    "record_media_quarantine must revoke EXECUTE from anon/authenticated",
    "complete_media_reinstatement must revoke EXECUTE from anon/authenticated",
    "begin_media_reinstatement must grant EXECUTE to authenticated",
    "begin_media_reinstatement must require quarantine_status=done",
    "quarantine in flight must block begin_media_reinstatement",
    "purge listing must skip events with an unexpired Storage lease",
    "purge holding the lease must block reinstatement",
    "owner insert at a removed asset key must be denied",
    "owner update at a removed asset key must be denied",
    "removed media must reject storage_path rebind",
    "list_pending_media_quarantine must exclude legacy_takedown",
    "abandon_stale_media_reinstatement must clear stale restoring",
    "seed_legacy_revoked_metadata_fixture must refuse a live path",
  ]) {
    if (!tdTest.includes(needle)) {
      fail(`hero19_takedown_retention.sql missing coverage marker: ${needle}`);
    }
  }
  ok("hero19_takedown_retention.sql covers takedown + retention");
}

const mediaTakedownIntegration = path.join(
  root,
  "apps",
  "web",
  "scripts",
  "media-takedown.integration.mts",
);
if (!existsSync(mediaTakedownIntegration)) {
  fail("media-takedown.integration.mts missing");
} else {
  const integ = readFileSync(mediaTakedownIntegration, "utf8");
  for (const needle of [
    "non-moderator must not take down",
    "self-moderator must not take down own upload",
    "owner/original public path must fail after takedown",
    "direct public-bucket after takedown",
    "owner download denied after takedown",
    "moderator download denied after takedown",
    "createSignedUrl denied after takedown",
    "pre-takedown signed URL must fail after quarantine",
    "quarantine must move public bytes off the original key",
    "reinstate moves back and access is restored",
    "reinstate after purge must fail",
    "purge must not delete active content",
    "assertNoStorageLeak",
    "self-reinstatement must be denied",
    "rejected self-reinstatement leaves bytes at the quarantine key",
    "expired reinstatement leaves bytes at the quarantine key",
    "failure after a successful move is resumed by reconcile",
    "purge never deletes a restoring event's bytes",
    "ops purge must physically delete revoked bytes",
    "ops purge must physically delete quarantine bytes",
    "unexpired revoked content must be preserved",
    "failed delete leaves item eligible",
    "retry must physically delete bytes",
    "quarantine failure path stays pending",
    "reconcile completes pending quarantine",
    "purge leaves nothing behind at quarantine",
    "legacy .revoked-* reconciliation",
    "simulated delete failure after realignment",
    "legacy removed asset referencing its original key gets cleaned after expiry",
    "a live (approved) asset's key is never touched",
    "an unexpired legacy item is preserved",
    "owner withdrawal enters retention",
    "MEDIA_TAKEDOWN_HTTP_BASE_URL",
    "authorized surfer footage before",
    "owner public after takedown",
    "anon public after reinstate",
    "quarantine in flight blocks begin_media_reinstatement",
    "quarantine in flight blocks purge listing",
    "stale (expired) lease can be reclaimed",
    "purge holding the lease blocks reinstatement",
    "after_copy reinstate must leave the quarantine key absent",
    "planted destination object is overwritten by the reviewed quarantine bytes",
    "owner upload attempt after takedown is denied",
    "abandon_stale_media_reinstatement reports abandoned",
    "legacy already-gone",
  ]) {
    if (!integ.includes(needle)) {
      fail(`media-takedown.integration.mts missing coverage marker: ${needle}`);
    }
  }
  ok("media-takedown.integration.mts covers delivery + purge authz");
}

const opsPurgeScript = path.join(
  root,
  "apps",
  "web",
  "scripts",
  "ops-purge-revoked-media.mts",
);
if (!existsSync(opsPurgeScript)) {
  fail("ops-purge-revoked-media.mts missing");
} else {
  const ops = readFileSync(opsPurgeScript, "utf8");
  for (const needle of [
    "list_revoked_media_due_for_purge",
    "complete_revoked_media_purge",
    "purgeAllRevokedMediaDue",
    "SUPABASE_SERVICE_ROLE_KEY",
    "PURGE_DRY_RUN",
    "left eligible for retry",
  ]) {
    if (!ops.includes(needle)) {
      fail(`ops-purge-revoked-media.mts missing marker: ${needle}`);
    }
  }
  if (ops.includes("purge_expired_revoked_media_storage")) {
    fail("ops-purge must not call SQL purge_expired_revoked_media_storage");
  }
  ok("ops purge revoked media script present");
}

const opsReconcileScript = path.join(
  root,
  "apps",
  "web",
  "scripts",
  "ops-reconcile-quarantine.mts",
);
if (!existsSync(opsReconcileScript)) {
  fail("ops-reconcile-quarantine.mts missing");
} else {
  const ops = readFileSync(opsReconcileScript, "utf8");
  for (const needle of [
    "reconcilePendingQuarantines",
    "reconcilePendingReinstatements",
    "reconcileLegacyRevokedMetadata",
    "SUPABASE_SERVICE_ROLE_KEY",
    "left eligible for retry",
  ]) {
    if (!ops.includes(needle)) {
      fail(`ops-reconcile-quarantine.mts missing marker: ${needle}`);
    }
  }
  ok("ops reconcile quarantine script present");
}

const quarantineLib = path.join(
  root,
  "apps",
  "web",
  "src",
  "lib",
  "media",
  "quarantine-storage.ts",
);
if (!existsSync(quarantineLib)) {
  fail("quarantine-storage.ts missing");
} else {
  const lib = readFileSync(quarantineLib, "utf8");
  for (const needle of [
    "quarantineMediaObject",
    "restoreQuarantinedMediaObject",
    "recordMediaQuarantine",
    "completePendingQuarantine",
    "completeRestoringReinstatement",
    "reconcilePendingQuarantines",
    "reconcilePendingReinstatements",
    "reconcileLegacyRevokedMetadata",
    "claimMediaStorageOp",
    "validateMediaStorageLease",
    "abandonStaleMediaReinstatement",
    "both absent",
    "upsert: true",
    "quarantine/",
    "refusing to delete quarantine copy",
  ]) {
    if (!lib.includes(needle)) {
      fail(`quarantine-storage.ts missing marker: ${needle}`);
    }
  }
  ok("quarantine-storage helper present");
}

const purgeLib = path.join(
  root,
  "apps",
  "web",
  "scripts",
  "lib",
  "purge-revoked-media.ts",
);
if (!existsSync(purgeLib)) {
  fail("purge-revoked-media.ts missing");
} else {
  const lib = readFileSync(purgeLib, "utf8");
  for (const needle of [
    "storageObjectAbsent",
    "storageObjectListed",
    "purgeRevokedMediaBatch",
    "completedEventIds",
    "failures",
    "refusing to delete live approved/ready media path",
    "complete_revoked_media_purge",
    "claim_media_storage_op",
    "validate_media_storage_lease",
    "p_lease_token",
  ]) {
    if (!lib.includes(needle)) {
      fail(`purge-revoked-media.ts missing marker: ${needle}`);
    }
  }
  ok("purge-revoked-media helper present");
}

if (process.exitCode) {
  console.error("Supabase validation failed");
  process.exit(process.exitCode);
}

console.log("Supabase offline validation passed");
