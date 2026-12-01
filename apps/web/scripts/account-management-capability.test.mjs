/**
 * HERO-45 audit findings 3/4: ordinary owner destructive/withdraw routes must
 * enforce the existing public.can_manage_own_media() capability.
 *
 * OFFLINE SOURCE CONTRACT ONLY. Parses the forward migration chain; no DB,
 * Auth, Storage, PostgREST or HTTP is used. RLS runtime behaviour is NOT
 * proven here (see supabase/tests/account_management_capability.sql, which is
 * author-only and NOT RUN by the author).
 *
 * Routes covered (each equivalent client entrypoint):
 *   media DELETE      markMediaUploadFailedAction / direct PostgREST DELETE
 *   Drop DELETE       direct PostgREST DELETE (surf_drops_owner_all USING)
 *   withdraw RPC      keepMediaPrivateAction / direct rpc()
 *   Storage UPDATE    storage.update / upsert / move in media-private
 *   Storage DELETE    storage.remove in media-private
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { test } from "node:test";

const migrationsDir = new URL("../../../supabase/migrations/", import.meta.url);
const NEW = "20261114020100_account_management_capability.sql";
const FIXTURE = new URL("../../../supabase/tests/account_management_capability.sql", import.meta.url);

const strip = (sql) => sql.replace(/--[^\n]*/g, "");
const norm = (s) => s.replace(/\s+/g, " ").trim();
const files = () => readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
const read = (f) => readFileSync(new URL(f, migrationsDir), "utf8");

/** Effective policies (name@table -> {text, file}) and functions after `upTo` (inclusive). */
function effective(upTo) {
  const policies = new Map();
  const functions = new Map();
  for (const f of files()) {
    if (upTo && f > upTo) break;
    const sql = strip(read(f));
    const re =
      /drop\s+policy\s+if\s+exists\s+(\w+)\s+on\s+([\w.]+)\s*;|create\s+policy\s+(\w+)\s+on\s+([\w.]+)[\s\S]*?;|create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\([^)]*\)[\s\S]*?\$\$[\s\S]*?\$\$\s*;/gi;
    for (const m of sql.matchAll(re)) {
      if (m[1]) policies.delete(`${m[1]}@${m[2]}`);
      else if (m[3]) policies.set(`${m[3]}@${m[4]}`, { text: norm(m[0]), file: f });
      else functions.set(m[5], { text: norm(m[0]), file: f });
    }
  }
  return { policies, functions };
}

const cmdOf = (t) => (/\bfor\s+(select|insert|update|delete|all)\b/i.exec(t)?.[1] ?? "all").toLowerCase();
const isRestrictive = (t) => /\bas\s+restrictive\b/i.test(t);
const CAP = /public\.can_manage_own_media\(\)/;

/** Policies that can affect a command on a table (FOR ALL counts). */
function governing(policies, table, cmd) {
  return [...policies].filter(([k, v]) => k.endsWith(`@${table}`) && [cmd, "all"].includes(cmdOf(v.text)));
}

/** Restrictive capability policy for table/cmd: every client role must be bound by it. */
function capabilityRestrictive(policies, table, cmd, bucket) {
  return governing(policies, table, cmd).filter(([, v]) => {
    if (!isRestrictive(v.text) || !CAP.test(v.text)) return false;
    if (bucket && !v.text.includes(`'${bucket}'`)) return false;
    const to = /\bto\s+([\w\s,]+?)\s+using\b/i.exec(v.text)?.[1];
    // No TO clause = PUBLIC; otherwise it must cover anon and authenticated.
    return !to || (/\banon\b/.test(to) && /\bauthenticated\b/.test(to)) || /\bpublic\b/.test(to);
  });
}

const prior = effective("20261114010200_optional_capture_time.sql");
const after = effective();

const ROUTES = [
  ["media DELETE", "public.media_assets", "delete", null],
  ["Drop DELETE", "public.surf_drops", "delete", null],
  ["private Storage UPDATE", "storage.objects", "update", "media-private"],
  ["private Storage DELETE", "storage.objects", "delete", "media-private"],
];

test("source-predicted RED: before the new migration no route enforces the capability", () => {
  for (const [label, table, cmd, bucket] of ROUTES) {
    const permissive = governing(prior.policies, table, cmd).filter(
      ([, v]) => !isRestrictive(v.text) && (!bucket || v.text.includes(`'${bucket}'`)),
    );
    assert.ok(permissive.length > 0, `${label}: expected an existing permissive policy`);
    assert.equal(capabilityRestrictive(prior.policies, table, cmd, bucket).length, 0, label);
    // Drop DELETE: surf_drops_owner_all mentions the capability only in WITH CHECK, which DELETE ignores.
    for (const [k, v] of permissive) {
      const using = /\busing\s*\(([\s\S]*?)\)\s*(with\s+check|;)/i.exec(v.text)?.[1] ?? "";
      assert.doesNotMatch(using, CAP, `${label}: ${k} USING already had capability (baseline drift)`);
    }
  }
  const w = prior.functions.get("withdraw_owned_media_publication");
  assert.ok(w, "withdraw RPC exists before");
  assert.doesNotMatch(w.text, CAP);
});

// Combined-source boundary: explicit source review, NOT semantic SQL validation.
// Chain: 20261114010200 (baseline) -> 20261114010400 (grouped moderation, precedes NEW)
// -> NEW 20261114020100 -> 20261115020200 (report detail) -> 20261118100000 (HERO-66
// Costa Ballena beaches, data only). Every migration after the
// baseline other than NEW must be one of these exactly reviewed files, byte for byte.
// An unknown file, a missing file or ANY byte change fails and needs explicit review,
// then a deliberate hand edit of this table. Benign changes pay that review cost too.
// Hashes are pinned by hand and must never be regenerated by a test run.
const BASELINE = "20261114010200_optional_capture_time.sql";
const REVIEWED_WINDOW = Object.freeze({
  "20261114010400_grouped_moderation_pagination.sql": "9c5f7f271be1b5041e8af404850a6b5aedde5e0bcf0b0d1e8284545de6398f80",
  "20261115020200_report_detail_anchor_page.sql": "c5beb21e049090d18d1ec8c3cb4cc256c95ac15d667d05c2ec145d15bd1fcfa6",
  // HERO-66: data-only insert of 3 Costa Ballena beaches (no grants, policies or functions).
  "20261118100000_costa_ballena_pilot_beaches.sql": "fd5fed517702089ac24b6f2de9a505ca271929f49d94648385f403212de14f29",
  // HERO-80, hand-pinned for review; see docs/HERO80_TRUSTED_VIDEO_DURATION.md.
  "20261118200000_hero80_trusted_video_duration.sql": "9dac83b9019cb562d4956de30b57ad9ba2ac5e71eee99e8755aa1608ee7e250b",
  // HERO-81, hand-pinned for review: media_shakas table (no client grants) and
  // give/withdraw/summary SECURITY DEFINER functions gated by public_media_eligible.
  "20261118210000_hero81_media_shakas.sql": "68a2f465a158c16ecd873510d809decbfc005737c841c57fcfa4c6b64ada47af",
  // TES-3, hand-pinned for review: moderator_hide_media SECURITY DEFINER
  // (moderator + reason required, authenticated only; sets moderation_status
  // removed, audits, optionally resolves the triggering report). No policy,
  // grant-to-anon or table change.
  "20261124100000_tes_moderator_hide_media.sql": "b79f30ee8542fea1df59450978086878d3325a8c05d962cf3f18fac453e854e3",
  // TES-3, hand-pinned for review: two RESTRICTIVE storage.objects policies
  // (insert, update; anon + authenticated; media-private only) refusing writes
  // to the caller's own hidden media path, plus their SECURITY DEFINER helper
  // media_private_path_is_hidden(text) scoped to auth.uid()'s own rows. Only
  // narrows access; no grant to tables, no permissive policy.
  "20261124110000_tes_hidden_media_path_closed.sql": "e1d09c9e196cb1a54d688b25b3fab89e21c309603b28f2063292b943cc0fe41b",
  // TES-3, hand-pinned for review: account_storage_cleanups table (RLS on, no
  // policy, no client grant; service_role select/update/delete only) and a
  // SECURITY DEFINER BEFORE DELETE trigger on profiles that records the media
  // ids of the account being deleted. No existing policy or grant changes.
  "20261130110000_tes_account_storage_cleanup.sql": "05a85b3d4376aa9ac18afc4a1f48c309dc160bf436745a74b692205fca9a02c7",
  // TES-3, hand-pinned for review: deleted_hidden_media_paths table (RLS on, no
  // policy, no grants), a SECURITY DEFINER AFTER DELETE trigger on media_assets
  // that records the path of a deleted hidden item, and two RESTRICTIVE
  // storage.objects policies (insert, update; anon + authenticated;
  // media-private only) refusing writes to the caller's own recorded paths, with
  // their SECURITY DEFINER helper scoped to auth.uid(). Only narrows access.
  "20261201100000_tes_deleted_hidden_path_closed.sql": "044f78870e570632b633f56c5ec22051e6b19c2ec0043cd5196022c6bc8202c8",
  // TES-3, hand-pinned for review: used_media_ids table (RLS on, no policy, no
  // grants), an AFTER INSERT trigger on media_assets (SECURITY DEFINER) that
  // refuses an id used before and a BEFORE UPDATE trigger that refuses a change
  // of id or owner, account_storage_cleanups.deleted_at made nullable, and two
  // SECURITY DEFINER functions executable by service_role only
  // (prepare_account_storage_cleanup, due_account_storage_cleanups). No existing
  // policy, client grant or function changes.
  "20261201110000_tes_account_cleanup_intent.sql": "2cda25cababd68660e593efb8e9510e965499b3f1c85ba44aa7c30027e40a0f8",
  // TES-3: used_media_ids gains owner_id (still no API access), written by the
  // same insert trigger; a service_role-only SECURITY DEFINER function
  // (account_cleanup_media_ids) adds an account's registered ids to its cleanup
  // record; a delete trigger on account_storage_cleanups forgets the owner when
  // a gone account's cleanup closes. No policy or client grant changes.
  "20261201120000_tes_account_cleanup_late_ids.sql": "51e33bf4428526a6b46b133c89f43e6f1df9831b34e22e798bc2be9f5e430929",
});
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Returns [{file, reason}] for every window file that is not exactly a reviewed file. */
function unreviewed(entries) {
  const rejects = [];
  for (const { name, bytes } of entries) {
    if (!Object.hasOwn(REVIEWED_WINDOW, name)) rejects.push({ file: name, reason: "unreviewed migration file" });
    else if (sha256(bytes) !== REVIEWED_WINDOW[name]) rejects.push({ file: name, reason: "reviewed migration bytes changed" });
  }
  for (const name of Object.keys(REVIEWED_WINDOW)) {
    if (!entries.some((e) => e.name === name)) rejects.push({ file: name, reason: "reviewed migration missing" });
  }
  return rejects;
}

const windowEntries = () =>
  files()
    .filter((f) => f > BASELINE && f !== NEW)
    .map((name) => ({ name, bytes: readFileSync(new URL(name, migrationsDir)) }));

test("new migration follows its baseline; every later window migration is an exactly reviewed file", () => {
  assert.ok(files().includes(NEW), `${NEW} missing`);
  assert.ok(NEW > BASELINE, "must sort after the prior baseline");
  assert.deepEqual(unreviewed(windowEntries()), []);
});

test("regression: plain, quote-obscured, arbitrary-byte and new-file changes are rejected", () => {
  const LATER = "20261115020200_report_detail_anchor_page.sql";
  const base = windowEntries();
  const C = "comment on function public.moderation_report_detail_page(uuid, uuid) is '--';";
  const payloads = ["grant authenticated to anon;", "alter table public.media_assets disable row level security;"];
  const appended = payloads.flatMap((p) => [
    `${p}\n`, // plain (caught by correction 1)
    `${C} ${p}\n${C}\n;\n`, // quote-obscured (bypassed correction 1's comment-stripping scanner)
  ]);
  appended.push(" ", "\n", "-- harmless comment\n"); // benign changes still need explicit review
  for (const tail of appended) {
    const mutated = base.map((e) => (e.name === LATER ? { ...e, bytes: Buffer.concat([e.bytes, Buffer.from(tail)]) } : e));
    assert.deepEqual(unreviewed(mutated), [{ file: LATER, reason: "reviewed migration bytes changed" }], JSON.stringify(tail));
  }
  // One flipped byte in the earlier window file.
  const flipped = base.map((e) => {
    if (e.name !== "20261114010400_grouped_moderation_pagination.sql") return e;
    const b = Buffer.from(e.bytes);
    b[0] ^= 1;
    return { ...e, bytes: b };
  });
  assert.equal(unreviewed(flipped).length, 1);
  // Unknown new file (later or inside the window) and a missing reviewed file.
  for (const p of payloads) {
    assert.deepEqual(unreviewed([...base, { name: "20261116000000_mutation.sql", bytes: Buffer.from(`${p}\n`) }]), [
      { file: "20261116000000_mutation.sql", reason: "unreviewed migration file" },
    ]);
    assert.deepEqual(unreviewed([...base, { name: "20261114015000_mutation.sql", bytes: Buffer.from(`${C} ${p}\n`) }]), [
      { file: "20261114015000_mutation.sql", reason: "unreviewed migration file" },
    ]);
  }
  assert.deepEqual(unreviewed(base.filter((e) => e.name !== LATER)), [{ file: LATER, reason: "reviewed migration missing" }]);
});

test("every owner destructive route is bound by a RESTRICTIVE capability policy (moderator branch kept)", () => {
  for (const [label, table, cmd, bucket] of ROUTES) {
    const found = capabilityRestrictive(after.policies, table, cmd, bucket);
    assert.equal(found.length, 1, `${label}: exactly one restrictive capability policy`);
    const [, { text, file }] = found[0];
    assert.equal(file, NEW, label);
    assert.equal(cmdOf(text), cmd, `${label}: scoped to ${cmd} only, never FOR ALL`);
    assert.match(text, /public\.is_moderator\(\)\s+or\s+public\.can_manage_own_media\(\)/, `${label}: moderator separation`);
    if (bucket) assert.match(text, /bucket_id is distinct from 'media-private'/, `${label}: other buckets untouched`);
    if (cmd === "update") {
      assert.match(text, /\bwith check\b/i, `${label}: new row checked too`);
    } else {
      assert.doesNotMatch(text, /\bwith check\b/i);
    }
  }
});

test("never widens: no permissive policy added/changed/dropped, other commands untouched", () => {
  const permissiveKeys = (p) => [...p].filter(([, v]) => !isRestrictive(v.text));
  assert.deepEqual(
    permissiveKeys(after.policies).map(([k, v]) => [k, v.text]),
    permissiveKeys(prior.policies).map(([k, v]) => [k, v.text]),
  );
  const added = [...after.policies.keys()].filter((k) => !prior.policies.has(k));
  assert.deepEqual(added.sort(), [
    "media_assets_owner_delete_capability@public.media_assets",
    // TES-3 (20261201100000 and 20261124110000, hand-pinned above): RESTRICTIVE only, so they can
    // only narrow access. Asserted restrictive below.
    "media_private_deleted_hidden_path_insert_closed@storage.objects",
    "media_private_deleted_hidden_path_update_closed@storage.objects",
    "media_private_hidden_path_insert_closed@storage.objects",
    "media_private_hidden_path_update_closed@storage.objects",
    "media_private_owner_delete_capability@storage.objects",
    "media_private_owner_update_capability@storage.objects",
    "surf_drops_owner_delete_capability@public.surf_drops",
  ]);
  for (const [prefix, file] of [
    ["media_private_hidden_path", "20261124110000_tes_hidden_media_path_closed.sql"],
    ["media_private_deleted_hidden_path", "20261201100000_tes_deleted_hidden_path_closed.sql"],
  ]) {
    for (const cmd of ["insert", "update"]) {
      const { text, file: from } = after.policies.get(`${prefix}_${cmd}_closed@storage.objects`);
      assert.ok(isRestrictive(text), `${prefix} ${cmd} must be restrictive`);
      assert.equal(cmdOf(text), cmd);
      assert.equal(from, file);
    }
  }
  const sql = strip(read(NEW));
  assert.doesNotMatch(sql, /drop\s+policy|alter\s+policy|disable\s+row|no\s+force|grant\s+(?!execute)/i);
  assert.doesNotMatch(sql, /\b(insert\s+into|update\s+public\.|delete\s+from)\b(?![\s\S]*?\$\$)/i);
  assert.doesNotMatch(sql, /user_roles|has_role|function\s+public\.(is_moderator|can_manage_own_media|publish_owned_media|finalize_media_upload|public_media_eligible|authorize_footage_candidate|revoke_footage_candidate_share)\b/i);
  // service_role may appear only in the restated prior REVOKE (never granted).
  const withoutRevoke = sql.replace(/revoke all on function public\.withdraw_owned_media_publication\(uuid\) from public,anon,service_role;/, "");
  assert.doesNotMatch(withoutRevoke, /media-public|service_role/i);
});

test("immutable-ready and ownership clauses survive on the permissive policies", () => {
  const del = after.policies.get("media_assets_owner_delete@public.media_assets").text;
  assert.match(del, /photographer_id = auth\.uid\(\) and status = 'uploading' and moderation_status = 'pending' and storage_bucket = 'media-private'/);
  for (const k of ["media_private_photographer_update@storage.objects", "media_private_photographer_delete@storage.objects"]) {
    const t = after.policies.get(k).text;
    assert.match(t, /auth\.uid\(\)::text = \(storage\.foldername\(name\)\)\[1\]/);
    assert.match(t, /m\.status = 'ready'/);
  }
  assert.match(after.policies.get("surf_drops_owner_all@public.surf_drops").text, /using \(photographer_id = auth\.uid\(\) or public\.is_moderator\(\)\)/);
});

test("withdraw RPC: prior body plus only the capability gate; ACL unchanged", () => {
  const before = prior.functions.get("withdraw_owned_media_publication").text;
  const now = after.functions.get("withdraw_owned_media_publication");
  assert.equal(now.file, NEW);
  const expected = before
    .replace(/^create function/i, "create or replace function")
    .replace("if auth.uid() is null then", "if auth.uid() is null or not public.can_manage_own_media() then");
  assert.equal(now.text, expected);
  assert.ok(now.text.indexOf("can_manage_own_media") < now.text.indexOf("for update"), "gate precedes lock/read");
  const sql = norm(strip(read(NEW)));
  assert.match(sql, /revoke all on function public\.withdraw_owned_media_publication\(uuid\) from public,\s?anon,\s?service_role;/);
  assert.match(sql, /grant execute on function public\.withdraw_owned_media_publication\(uuid\) to authenticated;/);
});

test("app routes unchanged: guarded actions still call the same backend entrypoints", () => {
  const studio = readFileSync(new URL("../src/app/actions/studio.ts", import.meta.url), "utf8");
  assert.match(studio, /export async function markMediaUploadFailedAction[\s\S]*?\.from\("media_assets"\)\s*\.delete\(\)/);
  assert.match(studio, /rpc\("withdraw_owned_media_publication"/);
  const upload = readFileSync(new URL("../src/lib/media/upload-client.ts", import.meta.url), "utf8");
  assert.match(upload, /upsert: false/);
});

test("SQL fixture covers every route with positives, controls and negatives (author-only)", () => {
  assert.ok(existsSync(FIXTURE), "fixture missing");
  const f = readFileSync(FIXTURE, "utf8");
  assert.match(f, /NOT RUN by the author/);
  assert.equal((f.match(/^begin;$/gm) ?? []).length, 1);
  assert.equal((f.match(/^rollback;$/gm) ?? []).length, 1);
  assert.doesNotMatch(f, /^commit;$/m);
  // Zero-row negatives must be paired with a rolled-back capable-claim control.
  assert.match(f, /probe_ok/);
  for (const route of ["delete from public.media_assets", "delete from public.surf_drops", "withdraw_owned_media_publication", "update storage.objects", "delete from storage.objects"]) {
    assert.ok(f.includes(route), `fixture lacks ${route}`);
  }
  for (const persona of ["owner_a", "other_b", "anon_c", "noprof_d", "mod_m"]) assert.ok(f.includes(persona), persona);
  assert.match(f, /'is_anonymous', true/);
});
