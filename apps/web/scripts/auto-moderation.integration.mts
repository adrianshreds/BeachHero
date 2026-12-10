// HERO-33 Phase 1 end to end: the operator tool (scripts/moderate-media.mts) as a child process against
// the real app server, plain PostgreSQL and local files; the moderator unhide flow the /mod and
// /media/[id] buttons run; the owner's view; refusals; fault injection at every unhide step; and
// concurrent hide and unhide. Disposable stack, synthetic accounts and media only.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { deleteMediaFlow } from "../src/lib/media/delete.ts";
import { hideMediaFlow } from "../src/lib/media/hide.ts";
import { prepareStoredMedia } from "../src/lib/media/publication-worker.ts";
import { unhideMediaFlow, type UnhideClient } from "../src/lib/media/unhide.ts";
import { startApp, startStack, type Stack } from "./lib/stack.mts";

const photo = readFileSync(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
const clipBytes = readFileSync(new URL("./fixtures/synthetic-clip.mp4", import.meta.url));
const WEB = new URL("..", import.meta.url).pathname;
const BEACH = "pavones";
const DATE = "2026-11-21";
const NOT_SURF = "Not surfing related.";
type Actor = Awaited<ReturnType<Stack["signIn"]>>;

let stack: Stack;
let app: Awaited<ReturnType<typeof startApp>>;
let owner: Actor;
let viewer: Actor;
let moderator: Actor;
let leaving: Actor;
const handle = `automod_${randomUUID().slice(0, 8)}`;

before(async () => {
  stack = await startStack();
  app = await startApp(stack);
  owner = await stack.signIn("automod-owner");
  viewer = await stack.signIn("automod-viewer");
  moderator = await stack.signIn("automod-moderator", { moderator: true });
  leaving = await stack.signIn("automod-leaving");
  const saved = await stack.db.account(owner.id).rpc("save_public_profile", { p_username: handle, p_bio: null });
  assert.equal(saved.data, "saved");
});
after(async () => {
  await app?.stop();
  await stack?.stop();
});

// ---- fixtures

function request(pathname: string, { as, spanish = false, headers = {} }: { as?: Actor; spanish?: boolean; headers?: Record<string, string> } = {}) {
  const cookies = [as?.cookie, spanish ? "bh-locale=es-CR" : undefined].filter(Boolean).join("; ");
  return fetch(app.origin + pathname, { redirect: "manual", headers: { ...headers, ...(cookies ? { cookie: cookies } : {}) } });
}
async function html(pathname: string, options?: Parameters<typeof request>[1]) {
  const response = await request(pathname, options);
  return { status: response.status, body: await response.text() };
}
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A photo uploaded through the app's own route and published by the publication worker. */
async function publishPhoto(actor: Actor = owner, caption = "Synthetic automod photo") {
  const id = randomUUID();
  const made = await stack.db.account(actor.id).query(
    `insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path, caption)
     values ($1, $2, $3, 'photo', 'image/jpeg', $4, $5)`, [id, BEACH, DATE, `${actor.id}/${id}.jpg`, caption]);
  assert.equal(made.error, null, made.error?.message);
  const put = await fetch(`${app.origin}/api/upload/${id}`, {
    method: "PUT", body: new Uint8Array(photo),
    headers: { cookie: actor.cookie, origin: app.origin, "content-type": "image/jpeg", "content-length": String(photo.length) },
  });
  assert.equal(put.status, 204);
  await stack.operator.query("delete from beachhero_private.publication_attempts where owner_id = $1", [actor.id]);
  const result = await prepareStoredMedia(stack.operatorAuthPool, actor.id, id, false, {
    store: stack.store, scoped: (account, scope) => stack.db.account(account, scope),
  });
  assert.equal(result, "published");
  return id;
}

/** A published clip with its public copy, registered the way the publisher leaves it. */
async function publishClip(actor: Actor = owner, caption = "Synthetic automod clip") {
  const id = randomUUID();
  const path = `${actor.id}/${id}.mp4`;
  await stack.operator.query(
    `insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at, caption)
     values ($1, $2, $3, $4, 'clip', 'video/mp4', $5, 'published', now(), $6)`, [id, actor.id, BEACH, DATE, path, caption]);
  const admin = stack.client.admin();
  assert.ifError((await admin.storage.from("media").upload(path, clipBytes, { contentType: "video/mp4" })).error);
  const rendition = `${actor.id}/rendition-${randomUUID()}.mp4`;
  assert.ifError((await admin.storage.from("media").upload(rendition, clipBytes, { contentType: "video/mp4" })).error);
  await stack.operator.query(
    `insert into beachhero_private.media_renditions (media_id, storage_path, content_type, object_id, revision, byte_size)
     select $1::uuid, o.name, o.metadata->>'mimetype', o.id, o.version, (o.metadata->>'size')::bigint
     from storage.objects o where o.bucket_id = 'media' and o.name = $2`, [id, rendition]);
  return id;
}

/** The item's files: registry ids of the original (under either name) and the public copy. */
async function files(id: string) {
  const { rows } = await stack.operator.query<{ kind: "original" | "rendition"; id: string }>(
    `select 'original' as kind, o.id::text from public.media m join storage.objects o on o.bucket_id = 'media' and o.name in (m.storage_path, m.quarantine_path)
      where m.id = $1
     union all select 'rendition', r.object_id::text from beachhero_private.media_renditions r where r.media_id = $1`, [id]);
  return rows;
}
const livePath = (kind: string, id: string) => join(stack.mediaRoot, kind === "original" ? "originals" : "renditions", id.slice(0, 2), id);
const quarantinePath = (kind: string, id: string) => join(stack.mediaRoot, "quarantine", kind, id);
async function where(id: string) {
  return (await files(id)).map(({ kind, id: object }) =>
    existsSync(livePath(kind, object)) ? (existsSync(quarantinePath(kind, object)) ? "both" : "live")
      : existsSync(quarantinePath(kind, object)) ? "quarantine" : "gone");
}
async function row(id: string) {
  const { rows } = await stack.operator.query(
    `select status, published_at, expires_at, storage_path, quarantine_path, hidden_reason, hidden_by, deleting_at
       from public.media where id = $1`, [id]);
  return rows[0] as { status: string; published_at: Date; expires_at: Date; storage_path: string; quarantine_path: string | null;
    hidden_reason: string | null; hidden_by: string | null; deleting_at: Date | null } | undefined;
}
const audits = async (id: string, action: string) => (await stack.operator.query<{ n: number }>(
  "select count(*)::int as n from public.moderation_actions where media_id = $1 and action = $2", [id, action])).rows[0].n;

/** Public playback: the bytes a guest receives, or the status when refused. */
async function playback(id: string, as?: Actor) {
  const response = await request(`/api/media/${id}`, { as });
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { status: response.status, sha: response.status === 200 ? sha(bytes) : null, cache: response.headers.get("cache-control") };
}

// ---- the operator tool as a child process

function cliEnv(extra: Record<string, string> = {}) {
  return { PATH: process.env.PATH ?? "", TMPDIR: process.env.TMPDIR ?? "/tmp", BEACHHERO_OPERATOR_DB_URL: stack.postgres.adminUrl,
    BEACHHERO_MEDIA_ROOT: stack.mediaRoot, BEACHHERO_DEPLOYMENT: "local", ...extra };
}
type CliResult = { status: number | null; json: Record<string, unknown>; stdout: string; stderr: string };
function parseCli(status: number | null, stdout: string, stderr: string): CliResult {
  // One JSON object on stdout, nothing else; nothing secret or personal anywhere in the output.
  const lines = stdout.split("\n").filter(Boolean);
  assert.equal(lines.length, 1, `stdout must be exactly one JSON object: ${stdout}${stderr}`);
  const password = decodeURIComponent(new URL(stack.postgres.adminUrl).password);
  for (const secret of [stack.postgres.adminUrl, password, owner.id, owner.email, leaving.id, leaving.email, "postgres://", "postgresql://"]) {
    assert.ok(!stdout.includes(secret) && !stderr.includes(secret), "the tool printed a secret or the owner's identity");
  }
  return { status, json: JSON.parse(lines[0]), stdout, stderr };
}
function cli(args: string[], env: Record<string, string> = {}): CliResult {
  const run = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/moderate-media.mts", ...args, "--json"],
    { cwd: WEB, encoding: "utf8", env: cliEnv(env) });
  return parseCli(run.status, run.stdout, run.stderr);
}
function cliAsync(args: string[]) {
  return new Promise<CliResult>((resolve) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/moderate-media.mts", ...args, "--json"],
      { cwd: WEB, env: cliEnv() });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => resolve(parseCli(status, stdout, stderr)));
  });
}
const moderatorFlow = (): UnhideClient & Parameters<typeof hideMediaFlow>[0] => {
  const db = stack.db.account(moderator.id);
  return { rpc: (fn, args) => db.rpc(fn, args), store: stack.store };
};

/** Every public surface that can show the capture: home (weekly map), gallery, map, profile, pins, media. */
async function surfaces(id: string) {
  return {
    home: (await html("/")).body.includes(id),
    gallery: (await html(`/gallery?beach=${BEACH}&date=${DATE}`)).body.includes(id),
    map: (await html(`/map?beach=${BEACH}`)).body.includes(id),
    profile: (await html(`/u/${handle}`)).body.includes(id),
    page: (await request(`/media/${id}`)).status,
    guest: (await playback(id)).status,
    other: (await playback(id, viewer)).status,
    landing: (await request(`/api/landing-clip/${id}`)).status,
  };
}

test("the tool refuses arguments it does not know, a remote database and settings passed as arguments", () => {
  const usage = cli(["hide", "--id", "not-a-uuid"]);
  assert.equal(usage.status, 2);
  assert.equal(usage.json.code, "usage");
  const remote = cli(["list-published"], { BEACHHERO_OPERATOR_DB_URL: "postgresql://owner:secret-pw@db.example.test/beachhero" });
  assert.deepEqual([remote.status, remote.json], [1, { ok: false, code: "failed", detail: "database_not_local" }]);
  assert.ok(!remote.stdout.includes("secret-pw"));
  const viaArg = cli(["list-published", "--db", stack.postgres.adminUrl]);
  assert.equal(viaArg.status, 2);
  const noEnv = cli(["list-published"], { BEACHHERO_OPERATOR_DB_URL: "" });
  assert.equal(noEnv.status, 2);
  // An unreachable local database is a failure by code only.
  const down = cli(["list-published"], { BEACHHERO_OPERATOR_DB_URL: "postgresql://owner:secret-pw@127.0.0.1:1/beachhero" });
  assert.deepEqual([down.status, down.json], [1, { ok: false, code: "failed" }]);
});

test("CLI hide removes the capture from every public surface on the next request; files quarantined, rows kept", { timeout: 180_000 }, async () => {
  const clip = await publishClip(owner, "Synthetic pinned clip");
  assert.equal((await stack.db.account(owner.id).rpc("set_clip_pin", { p_media_id: clip, p_pinned: true })).error, null);
  assert.equal((await stack.db.account(viewer.id).rpc("set_capture_shaka", { p_media_id: clip, p_active: true })).error, null);
  const before = await surfaces(clip);
  assert.deepEqual(before, { home: true, gallery: true, map: true, profile: true, page: 200, guest: 200, other: 200, landing: 200 });
  const bytes = (await playback(clip)).sha;
  const dates = await row(clip);

  // The review list shows it, oldest first, with the path of the public copy on disk.
  const listed = cli(["list-published", "--limit", "1000"]);
  assert.equal(listed.status, 0);
  const item = (listed.json.items as Record<string, unknown>[]).find((entry) => entry.mediaId === clip);
  assert.ok(item);
  assert.equal(item.untrustedCaption, "Synthetic pinned clip");
  const preview = item.preview as { path: string; contentType: string };
  assert.equal(preview.contentType, "video/mp4");
  assert.equal(sha(readFileSync(preview.path)), bytes, "the preview path is the public copy");
  assert.ok(!JSON.stringify(listed.json).includes(owner.id));

  const hidden = cli(["hide", "--id", clip]);
  assert.equal(hidden.status, 0, hidden.stdout);
  assert.deepEqual({ ...hidden.json, hiddenAt: typeof hidden.json.hiddenAt },
    { ok: true, result: "hidden", mediaId: clip, beachId: BEACH, kind: "clip", hiddenReason: NOT_SURF, hiddenAt: "string", environment: "local" });
  // The very next request, with no wait: no data cache anywhere.
  assert.deepEqual(await surfaces(clip), { home: false, gallery: false, map: false, profile: false, page: 404, guest: 404, other: 404, landing: 404 });
  const refused = await request(`/api/media/${clip}`);
  assert.match(refused.headers.get("cache-control") ?? "", /no-store/);
  assert.deepEqual(await where(clip), ["quarantine", "quarantine"]);
  const kept = await row(clip);
  assert.ok(kept && kept.status === "hidden" && kept.hidden_by === null && kept.hidden_reason === NOT_SURF);
  assert.deepEqual([kept.published_at, kept.expires_at], [dates!.published_at, dates!.expires_at]);
  assert.equal((await files(clip)).length, 2, "registry rows kept");
  // The pin row stays (hidden pins are filtered on read); the item is gone from the review list.
  assert.ok(!(cli(["list-published", "--limit", "1000"]).json.items as { mediaId: string }[]).some((entry) => entry.mediaId === clip));
  // Repeat: already_hidden, same fields, no second audit row.
  const again = cli(["hide", "--id", clip, "--reason", "Another reason"]);
  assert.equal(again.json.result, "already_hidden");
  assert.equal(again.json.hiddenReason, NOT_SURF);
  assert.equal(await audits(clip, "hide_media"), 1);

  // Moderators see it in Recently hidden (even without a report), with the localized reason.
  const mod = await html("/mod", { as: moderator, spanish: true });
  assert.equal(mod.status, 200);
  assert.ok(mod.body.includes(`/media/${clip}`));
  assert.ok(mod.body.includes("No está relacionada con el surf."));
  // Nobody else sees the reason, anywhere.
  for (const as of [undefined, viewer]) {
    const page = await html(`/media/${clip}`, { as });
    assert.equal(page.status, 404);
    assert.ok(!page.body.includes(NOT_SURF) && !page.body.includes("No está relacionada"));
    assert.notEqual((await html("/mod", { as })).body.includes(`/media/${clip}`), true);
  }
});

test("the owner sees the reason and the 24-hour promise on both pages in both languages, and can delete both copies", { timeout: 120_000 }, async () => {
  const id = await publishPhoto(owner, "Synthetic owner view");
  assert.equal(cli(["hide", "--id", id]).json.result, "hidden");
  const english = ["This capture is hidden: Not surfing related.", "If this was a false flag, it will be reviewed and unhidden within the next 24 hours."];
  const spanish = ["Esta captura está oculta: No está relacionada con el surf.", "Si fue un error, la revisaremos y volverá a ser visible en las próximas 24 horas."];
  for (const path of ["/me", `/media/${id}`]) {
    const en = await html(path, { as: owner });
    const es = await html(path, { as: owner, spanish: true });
    assert.equal(en.status, 200);
    for (const text of english) assert.ok(en.body.includes(text), `${path}: ${text}`);
    for (const text of spanish) assert.ok(es.body.includes(text), `${path}: ${text}`);
  }
  // Still no preview for the owner of a hidden capture.
  assert.equal((await playback(id, owner)).status, 404);

  // A custom reason displays verbatim and escaped.
  const custom = await publishPhoto(owner, "Synthetic custom reason");
  assert.equal(cli(["hide", "--id", custom, "--reason", "<b>Spam</b> & link"]).json.result, "hidden");
  const page = await html(`/media/${custom}`, { as: owner, spanish: true });
  assert.ok(page.body.includes("Esta captura está oculta: &lt;b&gt;Spam&lt;/b&gt; &amp; link"));
  assert.ok(!page.body.includes("<b>Spam</b>"));

  // Expired: the reason, without the promise.
  await stack.operator.query("update public.media set published_at = now() - interval '31 days', expires_at = now() - interval '1 minute' where id = $1", [custom]);
  const expired = await html("/me", { as: owner });
  assert.ok(expired.body.includes("This capture is hidden: &lt;b&gt;Spam&lt;/b&gt; &amp; link"));

  // Delete permanently: the row goes, and both the live and the quarantined copies.
  const objects = await files(id);
  const deleted = await deleteMediaFlow({ rpc: (fn, args) => stack.db.account(owner.id).rpc(fn, args), store: stack.store }, id);
  assert.deepEqual(deleted, { ok: true, result: "deleted" });
  assert.equal(await row(id), undefined);
  for (const { kind, id: object } of objects) {
    assert.ok(!existsSync(livePath(kind, object)) && !existsSync(quarantinePath(kind, object)), `${kind} left on disk`);
  }
});

test("unhide (moderator flow and CLI) restores the same bytes with unchanged dates; hide, unhide, hide, unhide", { timeout: 180_000 }, async () => {
  const id = await publishPhoto(owner, "Synthetic cycle");
  const original = await playback(id);
  assert.equal(original.status, 200);
  const dates = await row(id);
  const check = async () => {
    assert.deepEqual(await playback(id), original);
    assert.deepEqual(await where(id), ["live", "live"]);
    const now = await row(id);
    assert.deepEqual([now!.status, now!.published_at, now!.expires_at, now!.quarantine_path, now!.hidden_reason],
      ["published", dates!.published_at, dates!.expires_at, null, null]);
    assert.equal(now!.storage_path, dates!.storage_path);
    assert.ok((await html(`/gallery?beach=${BEACH}&date=${DATE}`)).body.includes(id));
  };

  // 1. Operator hide, moderator unhide (what the Unhide button runs).
  assert.equal(cli(["hide", "--id", id]).json.result, "hidden");
  assert.equal((await playback(id)).status, 404);
  assert.deepEqual(await unhideMediaFlow(moderatorFlow(), id, "Reviewed: false flag."), { ok: true, result: "unhidden" });
  await check();
  assert.deepEqual(await unhideMediaFlow(moderatorFlow(), id), { ok: true, result: "already_visible" });
  assert.equal(await audits(id, "unhide_media"), 1);

  // 2. A human unhide sticks: not listed again, the operator hide refuses, the override still works.
  assert.ok(!(cli(["list-published", "--limit", "1000"]).json.items as { mediaId: string }[]).some((entry) => entry.mediaId === id));
  assert.deepEqual(cli(["hide", "--id", id]).json, { ok: false, code: "previously_unhidden" });
  assert.equal(await row(id).then((r) => r?.status), "published");

  // 3. The moderator's own Hide still works after an unhide, and the CLI unhides that.
  assert.deepEqual(await hideMediaFlow(moderatorFlow(), id, "Synthetic moderator hide"), { ok: true, result: "hidden" });
  assert.deepEqual(await where(id), ["quarantine", "quarantine"]);
  const unhidden = cli(["unhide", "--id", id]);
  assert.deepEqual([unhidden.status, unhidden.json], [0, { ok: true, result: "unhidden", mediaId: id, environment: "local" }]);
  await check();
  assert.equal(cli(["unhide", "--id", id]).json.result, "already_visible");

  // 4. Again with the override: hide, unhide.
  assert.equal(cli(["hide", "--id", id, "--override-unhide"]).json.result, "hidden");
  assert.equal(cli(["unhide", "--id", id]).json.result, "unhidden");
  await check();
  assert.equal(await audits(id, "hide_media"), 3);
  assert.equal(await audits(id, "unhide_media"), 3);
  // The moderation log on /mod labels the unhide.
  const log = await html("/mod", { as: moderator });
  assert.ok(log.body.includes("unhide media"));
});

test("unhide refuses expired, deleting, inactive-owner and missing-file captures; each stays hidden", { timeout: 180_000 }, async () => {
  const [expired, deleting, gone, missing, unhideNever] = [await publishPhoto(), await publishPhoto(), await publishPhoto(leaving), await publishPhoto(), await publishPhoto()];
  for (const id of [expired, deleting, gone, missing]) assert.equal(cli(["hide", "--id", id]).json.result, "hidden");

  await stack.operator.query("update public.media set published_at = now() - interval '31 days', expires_at = now() - interval '1 minute' where id = $1", [expired]);
  assert.deepEqual(cli(["unhide", "--id", expired]).json, { ok: false, code: "expired" });
  assert.deepEqual(await unhideMediaFlow(moderatorFlow(), expired), { ok: false, stage: "check", code: "expired" });

  assert.equal((await stack.db.account(owner.id).rpc("begin_media_deletion", { p_media_id: deleting })).error, null);
  assert.deepEqual(cli(["unhide", "--id", deleting]).json, { ok: false, code: "deleting" });

  await stack.operator.query("insert into public.account_deletions (user_id) values ($1)", [leaving.id]);
  assert.deepEqual(cli(["unhide", "--id", gone]).json, { ok: false, code: "unavailable" });

  const [, renditionId] = (await files(missing)).map((file) => file.id);
  rmSync(quarantinePath("rendition", renditionId));
  const refused = cli(["unhide", "--id", missing]);
  assert.deepEqual([refused.status, refused.json], [1, { ok: false, code: "files_missing" }]);
  assert.deepEqual(await where(missing), ["quarantine", "gone"], "the original went back to quarantine");

  for (const id of [expired, deleting, gone, missing]) {
    assert.equal((await row(id))!.status, "hidden");
    assert.equal(await audits(id, "unhide_media"), 0);
    assert.equal((await playback(id)).status, 404);
  }
  // Operator refusals of the hide itself.
  assert.deepEqual(cli(["hide", "--id", randomUUID()]).json, { ok: false, code: "not_found" });
  assert.deepEqual(cli(["unhide", "--id", unhideNever]).json, { ok: true, result: "already_visible", mediaId: unhideNever, environment: "local" });
  // Guests, other accounts and suspended moderators cannot run the moderator steps.
  for (const actor of [viewer, owner]) {
    const db = stack.db.account(actor.id);
    assert.deepEqual(await unhideMediaFlow({ rpc: (fn, args) => db.rpc(fn, args), store: stack.store }, expired),
      { ok: false, stage: "check", code: "forbidden" });
    for (const fn of ["recent_hidden_media", "unhide_media_files", "finish_unhide_media"]) {
      assert.equal((await db.rpc(fn, fn === "recent_hidden_media" ? {} : { p_media_id: expired })).error?.code, "42501", fn);
    }
    const direct = await db.query("select beachhero_private.operator_hide_media($1::uuid, 'x-reason', true)", [expired]);
    assert.ok(direct.error, "operator_hide_media reachable from an app login");
  }
  const anon = stack.db.anon();
  assert.ok((await anon.rpc("unhide_media_check", { p_media_id: expired })).error);
  // No application login (nor the roles it switches to) can execute any operator or private unhide function.
  const { rows: reachable } = await stack.operator.query<{ role: string; fn: string }>(
    `select r.rolname as role, p.oid::regprocedure::text as fn
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      cross join pg_roles r
      where n.nspname = 'beachhero_private'
        and (p.proname like 'operator\\_%' or p.proname in ('unhide_media_state', 'unhide_media_file_rows', 'finish_unhide_media_as'))
        and r.rolname in ('bh_app', 'bh_better_auth_app', 'bh_sweep', 'anon', 'authenticated', 'service_role', 'beachhero_media_reader', 'beachhero_sweeper')
        and has_function_privilege(r.oid, p.oid, 'execute')`);
  assert.deepEqual(reachable, []);
  assert.equal((await stack.db.account(owner.id).query("select hidden_reason from public.media limit 1")).error?.code, "42501");
  assert.equal(await row(expired).then((r) => r?.status), "hidden");
});

test("fault injection at each unhide step leaves the item hidden or fully published, and a retry converges", { timeout: 240_000 }, async () => {
  type Fault = "check" | "files" | "move" | "verify" | "finish-lost-before" | "finish-lost-after" | "final-verify";
  const faults: Fault[] = ["check", "files", "move", "verify", "finish-lost-before", "finish-lost-after", "final-verify"];
  for (const fault of faults) {
    const id = await publishClip(owner, `Synthetic fault ${fault}`);
    const original = await playback(id);
    assert.equal(cli(["hide", "--id", id]).json.result, "hidden");
    const real = moderatorFlow();
    let moves = 0;
    let stats = 0;
    const faulty: UnhideClient = {
      async rpc(fn, args) {
        if (fault === "check" && fn === "unhide_media_check") return { data: null, error: { code: "08006" } };
        if (fault === "files" && fn === "unhide_media_files") return { data: null, error: { code: "08006" } };
        if (fault === "finish-lost-before" && fn === "finish_unhide_media") return { data: null, error: { code: "08006" } };
        if (fault === "finish-lost-after" && fn === "finish_unhide_media") {
          await real.rpc(fn, args);
          return { data: null, error: { code: "08006" } };
        }
        if (fault === "final-verify" && fn === "finish_unhide_media") {
          const result = await real.rpc(fn, args);
          // A file disappears from the live tree between the publish and the last check.
          const [first] = await files(id);
          await stack.store.quarantine(first.kind, first.id);
          return result;
        }
        return real.rpc(fn, args);
      },
      store: {
        unquarantine: async (kind, object) => {
          if (fault === "move" && ++moves === 2) throw new Error("synthetic disk failure");
          return stack.store.unquarantine(kind, object);
        },
        quarantine: (kind, object) => stack.store.quarantine(kind, object),
        stat: async (kind, object, options) => {
          if (fault === "verify" && ++stats === 1) throw new Error("synthetic disk failure");
          return stack.store.stat(kind, object, options);
        },
      },
    };
    const first = await unhideMediaFlow(faulty, id);
    const state = (await row(id))!.status;
    if (fault === "final-verify") {
      assert.deepEqual(first, { ok: true, result: "unhidden" }, "the flow repaired the file itself");
    } else {
      assert.equal(first.ok, false, fault);
    }
    // Whatever happened, the invariant holds: published means every file live; hidden means refused.
    if (state === "published") assert.deepEqual(await where(id), ["live", "live"], fault === "finish-lost-after" ? "committed" : fault);
    else assert.equal((await playback(id)).status, 404, fault);
    assert.equal(state === "published", fault === "finish-lost-after" || fault === "final-verify", `${fault}: ${state}`);

    // One retry, through the real flow, converges.
    const retry = await unhideMediaFlow(real, id);
    assert.ok(retry.ok, `${fault}: ${JSON.stringify(retry)}`);
    assert.deepEqual(await where(id), ["live", "live"], fault);
    assert.deepEqual(await playback(id), original, fault);
    assert.equal(await audits(id, "unhide_media"), 1, `${fault}: one audit row`);
  }
});

test("fault injection through the CLI: a failed move reports pending, and re-running finishes", { timeout: 120_000 }, async () => {
  const id = await publishClip(owner, "Synthetic CLI fault");
  const original = await playback(id);
  const [originalFile, renditionFile] = await files(id);
  // Hide: the quarantine folder refuses the move.
  assert.equal(cli(["hide", "--id", await publishClip()]).json.result, "hidden"); // makes sure the folders exist
  const quarantineFolder = join(stack.mediaRoot, "quarantine", "rendition");
  chmodSync(quarantineFolder, 0o500);
  let pending: CliResult;
  try {
    pending = cli(["hide", "--id", id]);
  } finally { chmodSync(quarantineFolder, 0o700); }
  assert.equal(pending.status, 1);
  assert.deepEqual({ ...pending.json, hiddenAt: typeof pending.json.hiddenAt },
    { ok: false, code: "revoke_pending", mediaId: id, beachId: BEACH, kind: "clip", hiddenReason: NOT_SURF, hiddenAt: "string", environment: "local" });
  assert.equal((await playback(id)).status, 404, "already hidden");
  assert.deepEqual(await where(id), ["quarantine", "live"]);
  const finished = cli(["hide", "--id", id]);
  assert.equal(finished.json.result, "already_hidden");
  assert.deepEqual(await where(id), ["quarantine", "quarantine"]);

  // Unhide: the live folder refuses the move back.
  const liveFolder = join(livePath("rendition", renditionFile.id), "..");
  chmodSync(liveFolder, 0o500);
  let stuck: CliResult;
  try {
    stuck = cli(["unhide", "--id", id]);
  } finally { chmodSync(liveFolder, 0o700); }
  assert.deepEqual([stuck.status, stuck.json], [1, { ok: false, code: "restore_pending" }]);
  assert.equal((await row(id))!.status, "hidden");
  assert.equal((await playback(id)).status, 404, "still hidden, still refused");
  assert.ok(existsSync(livePath("original", originalFile.id)));
  assert.equal(cli(["unhide", "--id", id]).json.result, "unhidden");
  assert.deepEqual(await playback(id), original);
});

test("concurrent unhides and a hide racing an unhide never leave a published capture with a quarantined file", { timeout: 300_000 }, async () => {
  // Two moderators (or two tabs) press Unhide at once.
  const id = await publishClip(owner, "Synthetic double unhide");
  assert.equal(cli(["hide", "--id", id]).json.result, "hidden");
  const results = await Promise.all([unhideMediaFlow(moderatorFlow(), id), unhideMediaFlow(moderatorFlow(), id), cliAsync(["unhide", "--id", id])]);
  const outcomes = [results[0], results[1], results[2].json].map((r) => (r as { result?: string }).result).sort();
  assert.deepEqual(outcomes, ["already_visible", "already_visible", "unhidden"]);
  assert.equal(await audits(id, "unhide_media"), 1);
  assert.deepEqual(await where(id), ["live", "live"]);

  // The operator hide (override) against moderator unhides, many rounds.
  for (let round = 0; round < 6; round++) {
    const hideRun = cliAsync(["hide", "--id", id, "--override-unhide"]);
    const unhideRun = new Promise((resolve) => setTimeout(resolve, round * 15)).then(() => unhideMediaFlow(moderatorFlow(), id));
    const [hidden, unhidden] = await Promise.all([hideRun, unhideRun]);
    const state = (await row(id))!.status;
    const files = await where(id);
    if (state === "published") assert.deepEqual(files, ["live", "live"], `round ${round}: ${JSON.stringify([hidden.json, unhidden])}`);
    else assert.equal((await playback(id)).status, 404, `round ${round}`);
    // One retry of whichever side should win converges the files.
    if (state === "hidden") {
      assert.ok(["hidden", "already_hidden"].includes(String(cli(["hide", "--id", id, "--override-unhide"]).json.result)));
      assert.deepEqual(await where(id), ["quarantine", "quarantine"], `round ${round}`);
      assert.equal(cli(["unhide", "--id", id]).json.result, "unhidden");
    } else {
      assert.ok((await unhideMediaFlow(moderatorFlow(), id)).ok);
    }
    assert.deepEqual(await where(id), ["live", "live"], `round ${round}`);
    assert.equal((await row(id))!.status, "published");
  }
});
