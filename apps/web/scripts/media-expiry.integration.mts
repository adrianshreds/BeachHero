// Published media expiry end to end: real app server, plain PostgreSQL, local files and the job's
// command line as its own limited login (bh_sweep). The clock is moved by setting rows back in time
// as the database owner; nothing waits. Disposable stack, synthetic media only.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import pg from "pg";
import { deleteMediaFlow } from "../src/lib/media/delete.ts";
import { formatExpiryDate } from "../src/lib/media/expiry.ts";
import { hideMediaFlow } from "../src/lib/media/hide.ts";
import { prepareStoredMedia } from "../src/lib/media/publication-worker.ts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { startApp, startStack, type Stack } from "./lib/stack.mts";

const photo = readFileSync(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
const clipBytes = readFileSync(new URL("./fixtures/synthetic-clip.mp4", import.meta.url));
const WEB = new URL("..", import.meta.url).pathname;
type Actor = Awaited<ReturnType<Stack["signIn"]>>;

let stack: Stack;
let app: Awaited<ReturnType<typeof startApp>>;
let owner: Actor;
let viewer: Actor;
let moderator: Actor;

before(async () => {
  stack = await startStack();
  app = await startApp(stack);
  owner = await stack.signIn("expiry-owner");
  viewer = await stack.signIn("expiry-viewer");
  moderator = await stack.signIn("expiry-moderator", { moderator: true });
});
after(async () => {
  await app?.stop();
  await stack?.stop();
});

function request(pathname: string, { cookie, spanish = false }: { cookie?: string; spanish?: boolean } = {}) {
  const cookies = [cookie, spanish ? "bh-locale=es-CR" : undefined].filter(Boolean).join("; ");
  return fetch(app.origin + pathname, { redirect: "manual", headers: cookies ? { cookie: cookies } : {} });
}
const page = async (pathname: string, options?: { cookie?: string; spanish?: boolean }) => {
  const response = await request(pathname, options);
  return { status: response.status, body: await response.text(), cache: response.headers.get("cache-control") };
};

async function publishPhoto(actor: Actor = owner) {
  const id = randomUUID();
  const made = await stack.db.account(actor.id).query(
    `insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path, caption)
     values ($1, 'pavones', '2026-11-21', 'photo', 'image/jpeg', $2, 'Synthetic expiry')`, [id, `${actor.id}/${id}.jpg`]);
  assert.equal(made.error, null, made.error?.message);
  const put = await fetch(`${app.origin}/api/upload/${id}`, {
    method: "PUT", body: new Uint8Array(photo),
    headers: { cookie: actor.cookie, origin: app.origin, "content-type": "image/jpeg", "content-length": String(photo.length) },
  });
  assert.equal(put.status, 204);
  // The fixtures publish more than the hourly cap allows one account; the cap has its own suite.
  await stack.operator.query("delete from beachhero_private.publication_attempts where owner_id = $1", [actor.id]);
  const result = await prepareStoredMedia(stack.operatorAuthPool, actor.id, id, false, {
    store: stack.store, scoped: (account, scope) => stack.db.account(account, scope),
  });
  assert.equal(result, "published");
  return id;
}

/** A published clip with a public copy, registered the way the publisher leaves it (no video decoder needed). */
async function publishClip(actor: Actor = owner) {
  const id = randomUUID();
  const path = `${actor.id}/${id}.mp4`;
  await stack.operator.query(
    `insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at)
     values ($1, $2, 'pavones', '2026-11-21', 'clip', 'video/mp4', $3, 'published', now())`, [id, actor.id, path]);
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

/** The fake clock: published 31 days ago, expired a minute ago. */
const backdate = (ids: string[]) => stack.operator.query(
  "update public.media set published_at = now() - interval '31 days', expires_at = now() - interval '1 minute' where id = any($1::uuid[])", [ids]);

/** Registry object ids of an item (original under either name, and its public copy). */
async function objectIds(ids: string[]) {
  const { rows } = await stack.operator.query<{ id: string }>(
    `select o.id::text from public.media m join storage.objects o on o.bucket_id = 'media' and o.name in (m.storage_path, m.quarantine_path)
      where m.id = any($1::uuid[])
     union select r.object_id::text from beachhero_private.media_renditions r where r.media_id = any($1::uuid[])`, [ids]);
  return rows.map((row) => row.id);
}
const onDisk = (id: string) => [join("originals", id.slice(0, 2), id), join("renditions", id.slice(0, 2), id),
  join("quarantine", "original", id), join("quarantine", "rendition", id)].some((path) => existsSync(join(stack.mediaRoot, path)));
const rowsLeft = async (ids: string[]) => (await stack.operator.query<{ n: number }>(
  "select count(*)::int as n from public.media where id = any($1::uuid[])", [ids])).rows[0].n;

function jobEnv(mode: string | undefined) {
  return { PATH: process.env.PATH ?? "", BEACHHERO_MEDIA_ROOT: stack.mediaRoot, BEACHHERO_SWEEP_DB_URL: stack.sweepUrl,
    ...(mode === undefined ? {} : { BEACHHERO_MEDIA_EXPIRY: mode }) };
}
function job(mode: string | undefined, ...args: string[]) {
  const run = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/media-expiry.mts", ...args],
    { cwd: WEB, encoding: "utf8", env: jobEnv(mode) });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr, output: run.stdout + run.stderr };
}
function jobAsync(mode: string, ...args: string[]) {
  return new Promise<{ status: number | null; output: string }>((resolve) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/media-expiry.mts", ...args],
      { cwd: WEB, env: jobEnv(mode) });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("close", (status) => resolve({ status, output }));
  });
}

test("a clock jump in a 9-item library is refused; only the operator's exact --accept-due passes it", async () => {
  const library = [];
  for (let i = 0; i < 9; i++) library.push(await publishPhoto());
  // As if the database clock jumped a month ahead: six of the nine items look due.
  const jumped = library.slice(0, 6);
  await backdate(jumped);
  const refused = job("apply", "--apply");
  assert.equal(refused.status, 1, refused.output);
  assert.match(refused.stderr, /Refused: 6 due is more than half of all 9 item\(s\)/);
  assert.match(refused.stderr, /--accept-due=6/);
  assert.equal(await rowsLeft(library), 9, "nothing deleted");
  const wrong = job("apply", "--apply", "--accept-due=5");
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /does not match the 6 item\(s\) due now/);
  assert.equal(await rowsLeft(library), 9);
  const accepted = job("apply", "--apply", "--accept-due=6");
  assert.equal(accepted.status, 0, accepted.output);
  assert.match(accepted.stderr, /OPERATOR OVERRIDE: --accept-due=6 matches the 6 item\(s\) due now; the tripwire \(more than half the library\) is skipped for this run only/);
  assert.match(accepted.stdout, /Expired 6 item\(s\)/);
  assert.equal(await rowsLeft(library), 3);
  // One-shot: the next run is judged afresh.
  const next = await publishPhoto();
  await backdate([next, ...library.slice(6)]);
  assert.equal(job("apply", "--apply", "--accept-due=6").status, 1, "a stale count is refused");
  await stack.operator.query("update public.media set expires_at = now() + interval '30 days' where id = any($1::uuid[])", [[next, ...library.slice(6)]]);
});

test("the date is shown in Costa Rica time, and an expired item leaves every public surface before the job runs", async () => {
  const expiring = await publishPhoto();
  const clip = await publishClip();
  const live = await publishPhoto();
  const { rows: [{ expires_at }] } = await stack.operator.query<{ expires_at: Date }>("select expires_at from public.media where id = $1", [live]);
  const english = formatExpiryDate(expires_at.toISOString(), "en")!;
  const spanish = formatExpiryDate(expires_at.toISOString(), "es-CR")!;

  const guest = await page(`/media/${live}`);
  assert.equal(guest.status, 200);
  assert.ok(guest.body.includes("Available until <time"), "guest sees the date");
  assert.ok(guest.body.includes(english), `the Costa Rica date ${english} is shown`);
  assert.ok(guest.body.includes("Want to keep it? Sign in and download it before"));
  assert.ok((await page(`/media/${live}`, { spanish: true })).body.includes("Disponible hasta el <time"));
  assert.ok((await page(`/media/${live}`, { spanish: true })).body.includes(spanish));
  const visitor = await page(`/media/${live}`, { cookie: viewer.cookie });
  assert.ok(visitor.body.includes("Download it before"), "a signed-in visitor gets the download hint");
  const mine = await page(`/media/${live}`, { cookie: owner.cookie });
  assert.ok(mine.body.includes("Removed automatically on"), "the owner sees the removal date");
  assert.ok(!mine.body.includes("Want to keep it?"));
  const list = await page("/me", { cookie: owner.cookie });
  assert.ok(list.body.includes("Published photos and clips are removed automatically about 30 days after you publish them"));
  assert.ok(list.body.includes(english));
  assert.ok((await page("/upload", { cookie: owner.cookie })).body.includes("Published photos and clips are removed automatically about 30 days"));

  await backdate([expiring, clip]);
  for (const cookie of [undefined, viewer.cookie, owner.cookie, moderator.cookie]) {
    const media = await page(`/api/media/${expiring}`, { cookie });
    assert.equal(media.status, 404);
    assert.match(media.cache ?? "", /no-store/);
    assert.equal((await page(`/api/media/${clip}`, { cookie })).status, 404);
  }
  assert.equal((await page(`/api/landing-clip/${clip}`)).status, 404);
  assert.equal((await page(`/api/media/${live}`)).status, 200, "an item that has not expired is still served");
  for (const cookie of [undefined, viewer.cookie]) {
    const gone = await page(`/media/${expiring}`, { cookie });
    assert.equal(gone.status, 404);
    assert.ok(gone.body.includes("captures are deleted automatically about 30 days after they are published"));
  }
  assert.ok((await page(`/media/${expiring}`, { spanish: true })).body.includes("se borran automáticamente unos 30 días después de publicarse"));
  const removing = await page(`/media/${expiring}`, { cookie: owner.cookie });
  assert.equal(removing.status, 200);
  assert.ok(removing.body.includes("Being removed."));
  assert.ok(!removing.body.includes(`/api/media/${expiring}`), "no player, image or download for an expired item");
  assert.ok((await page(`/media/${expiring}`, { cookie: moderator.cookie })).body.includes("Being removed."));
  assert.ok((await page("/me", { cookie: owner.cookie })).body.includes("Being removed."));
  const gallery = await page("/gallery?beach=pavones&date=2026-11-21");
  assert.ok(!gallery.body.includes(expiring) && !gallery.body.includes(clip) && gallery.body.includes(live));
  // Clean up for the next test: everything here expires now, except the live item.
  assert.equal(job("apply", "--apply").status, 0);
});

test("the job: off and dry run touch nothing; apply removes files, registry rows, rows and their Shakas and reports", async () => {
  const photoId = await publishPhoto();
  const clip = await publishClip();
  const hidden = await publishPhoto();
  const modClient = { rpc: (fn: string, args: Record<string, unknown>) => stack.db.account(moderator.id).rpc(fn, args), store: stack.store };
  assert.deepEqual(await hideMediaFlow(modClient, hidden, "Synthetic hide"), { ok: true, result: "hidden" });
  const live = await publishPhoto();
  const due = [photoId, clip, hidden];
  await stack.operator.query("insert into beachhero_private.shaka_reactions (account_id, media_id) values ($1, $2)", [viewer.id, clip]);
  await stack.operator.query("insert into public.reports (media_id, reporter_id, reason) values ($1, $2, 'spam')", [photoId, viewer.id]);
  await backdate(due);
  const objects = await objectIds(due);
  assert.equal(objects.length, 6, "an original and a public copy each");
  assert.ok(objects.every(onDisk));
  assert.ok((await objectIds([hidden])).every((id) => existsSync(join(stack.mediaRoot, "quarantine", "original", id)) ||
    existsSync(join(stack.mediaRoot, "quarantine", "rendition", id))), "the hidden item's files are in quarantine");

  const off = job("off", "--apply");
  assert.equal(off.status, 0, off.output);
  assert.match(off.stdout, /disabled/);
  assert.doesNotMatch(off.stdout, /Would expire/);
  assert.doesNotMatch(off.output, /inventory complete/, "an off run is never a dry-run inventory");
  // Two days past the date: overdue. Every mode that deletes nothing now fails (the unit alerts).
  await stack.operator.query("update public.media set expires_at = now() - interval '2 days' where id = $1", [photoId]);
  for (const mode of ["off", "dry-run", undefined]) {
    const late = job(mode, "--apply");
    assert.equal(late.status, 1, `${mode}: ${late.output}`);
    assert.match(late.stderr, /Overdue: 1 item\(s\) are more than 36 hours past their expiry date and still stored/);
    if (mode === "off") assert.doesNotMatch(late.output, /inventory complete/);
    else assert.match(late.stdout, /^Media expiry dry run inventory complete \(invocation none\): due 3 of \d+, would expire 3, 1 overdue\. Nothing was deleted\.$/m,
      "a completed inventory with an overdue warning still says it completed");
  }
  assert.ok(objects.every(onDisk), "the alarm deletes nothing");
  await backdate([photoId]);
  const unset = job(undefined, "--apply");
  assert.equal(unset.status, 0, unset.output);
  assert.match(unset.stdout, /dry run/);
  for (const id of due) assert.match(unset.stdout, new RegExp(`Would expire ${id} published \\S+ expired \\S+ files original,rendition`));
  assert.match(unset.stdout, /Due 3 of \d+/);
  assert.match(unset.stdout.trimEnd().split("\n").at(-1) ?? "", /^Media expiry dry run inventory complete \(invocation none\): due 3 of \d+, would expire 3\. Nothing was deleted\.$/,
    "the completion line comes last");
  // Under systemd the unit's invocation id is printed (media-expiry-mode.sh apply matches it with the journal's trusted field).
  const invocation = "0123456789abcdef0123456789abcdef";
  const underUnit = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/media-expiry.mts"],
    { cwd: WEB, encoding: "utf8", env: { ...jobEnv("dry-run"), INVOCATION_ID: invocation } });
  assert.equal(underUnit.status, 0, underUnit.stdout + underUnit.stderr);
  assert.match(underUnit.stdout, new RegExp(`^Media expiry dry run inventory complete \\(invocation ${invocation}\\): due 3 of \\d+, would expire 3\\.`, "m"));
  const odd = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/media-expiry.mts"],
    { cwd: WEB, encoding: "utf8", env: { ...jobEnv("dry-run"), INVOCATION_ID: "not-an-id\nMedia expiry dry run inventory complete" } });
  assert.match(odd.stdout, /^Media expiry dry run inventory complete \(invocation none\): /m, "an unexpected invocation value is never echoed");
  assert.match(job("apply").stdout, /dry run \(BEACHHERO_MEDIA_EXPIRY=apply, no --apply\)/, "--apply is needed too");
  assert.equal(job("dry-run", "--apply").status, 0);
  assert.ok(objects.every(onDisk), "nothing was removed");
  assert.equal((await stack.operator.query("select count(*)::int as n from public.media where id = any($1::uuid[]) and deleting_at is null", [due])).rows[0].n, 3);
  assert.equal((await stack.operator.query("select count(*)::int as n from storage.objects where id = any($1::uuid[])", [objects])).rows[0].n, 6);

  const applied = job("apply", "--apply");
  assert.equal(applied.status, 0, applied.output);
  assert.doesNotMatch(applied.output, /inventory complete/, "an apply run is not a dry-run inventory");
  assert.match(applied.stdout, /Expired 3 item\(s\) in 1 batch\(es\), removed 6 file\(s\)/);
  assert.ok(!objects.some(onDisk), "every file is gone, including the quarantined ones");
  assert.equal(await rowsLeft(due), 0);
  const left = await stack.operator.query<{ objects: number; renditions: number; shakas: number; reports: number; audit: number }>(`select
    (select count(*) from storage.objects where id = any($2::uuid[]))::int as objects,
    (select count(*) from beachhero_private.media_renditions where media_id = any($1::uuid[]))::int as renditions,
    (select count(*) from beachhero_private.shaka_reactions where media_id = any($1::uuid[]))::int as shakas,
    (select count(*) from public.reports where media_id = any($1::uuid[]))::int as reports,
    (select count(*) from public.moderation_actions where media_id = $3)::int as audit`, [due, objects, hidden]);
  assert.deepEqual(left.rows[0], { objects: 0, renditions: 0, shakas: 0, reports: 0, audit: 1 });
  assert.equal((await page(`/api/media/${live}`)).status, 200, "an item that is not due is untouched");
  assert.ok((await objectIds([live])).every(onDisk));
  for (const text of [unset.output, applied.output]) {
    assert.doesNotMatch(text, new RegExp(`${owner.id}|${stack.mediaRoot}|Synthetic|password`, "i"), "ids, dates and counts only");
  }
  const again = job("apply", "--apply");
  assert.equal(again.status, 0, again.output);
  assert.match(again.stdout, /Due 0 of/);

  // The job's login reaches only its own functions.
  const probe = new pg.Client({ connectionString: stack.sweepUrl });
  await probe.connect();
  try {
    await assert.rejects(probe.query("select * from public.media"), /permission denied/);
    await assert.rejects(probe.query("update public.media set expires_at = now() where id = $1", [live]), /permission denied/);
    assert.equal((await probe.query("select beachhero_private.expire_media_begin($1::uuid) as s", [live])).rows[0].s, "skip");
  } finally {
    await probe.end();
  }
});

test("an interrupted item is finished by the next run; a file that cannot be removed is reported by id, the others finish", async () => {
  assert.notEqual(process.getuid?.(), 0, "run as an ordinary account: root ignores the directory permission this test relies on");
  const interrupted = await publishPhoto();
  let blocked = await publishPhoto();
  await backdate([interrupted, blocked]);
  // A run that stopped after its first file.
  const sweeper = new pg.Client({ connectionString: stack.sweepUrl });
  await sweeper.connect();
  let remaining: string;
  try {
    assert.equal((await sweeper.query("select beachhero_private.expire_media_begin($1::uuid) as s", [interrupted])).rows[0].s, "marked");
    const files = (await sweeper.query<{ kind: "original" | "rendition"; object_id: string }>(
      "select kind, object_id from beachhero_private.expire_media_files($1::uuid) order by kind", [interrupted])).rows;
    assert.equal(files.length, 2);
    await stack.store.remove(files[0].kind, files[0].object_id);
    await sweeper.query("select beachhero_private.expire_media_file_removed($1::uuid, $2::uuid)", [interrupted, files[0].object_id]);
    remaining = files[1].object_id;
  } finally {
    await sweeper.end();
  }
  assert.equal((await page(`/api/media/${interrupted}`)).status, 404);
  // The blocked item's original sits in a directory the job cannot write to; never the one the other item still needs.
  const shard = async (id: string) => (await stack.operator.query<{ id: string }>(
    "select o.id::text from public.media m join storage.objects o on o.name = m.storage_path where m.id = $1", [id])).rows[0].id.slice(0, 2);
  while ((await shard(blocked)) === remaining.slice(0, 2)) {
    blocked = await publishPhoto();
    await backdate([blocked]);
  }
  const locked = join(stack.mediaRoot, "originals", await shard(blocked));
  chmodSync(locked, 0o500);
  try {
    const failed = job("apply", "--apply");
    assert.equal(failed.status, 1, failed.output);
    assert.match(failed.stderr, new RegExp(`Item ${blocked} not finished: Error EACCES`));
    assert.doesNotMatch(failed.output, new RegExp(stack.mediaRoot), "no path in the report");
    assert.equal(await rowsLeft([interrupted]), 0, "the interrupted item was finished");
    assert.ok(!onDisk(remaining));
    const marked = await stack.operator.query("select deleting_at from public.media where id = $1", [blocked]);
    assert.ok(marked.rows[0]?.deleting_at, "the blocked item stays marked, out of every view");
    assert.equal((await page(`/api/media/${blocked}`)).status, 404);
  } finally {
    chmodSync(locked, 0o700);
  }
  const retried = job("apply", "--apply");
  assert.equal(retried.status, 0, retried.output);
  assert.equal(await rowsLeft([blocked]), 0);
});

test("the tripwire: more due than --max-due deletes nothing and exits 1; a dry run still lists them for review", async () => {
  const ids = [await publishPhoto(), await publishPhoto(), await publishPhoto()];
  await backdate(ids);
  const refused = job("apply", "--apply", "--max-due", "2");
  assert.equal(refused.status, 1, refused.output);
  assert.match(refused.stderr, /Refused: 3 due is more than --max-due 2/);
  assert.doesNotMatch(refused.stdout, /Expiring/);
  assert.equal(await rowsLeft(ids), 3);
  assert.equal((await stack.operator.query("select count(*)::int as n from public.media where id = any($1::uuid[]) and deleting_at is not null", [ids])).rows[0].n, 0);
  // The unit takes its tripwire size from the env file; a hand-given --max-due wins.
  const fromEnv = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/media-expiry.mts"],
    { cwd: WEB, encoding: "utf8", env: { ...jobEnv("dry-run"), BEACHHERO_MEDIA_EXPIRY_MAX_DUE: "2" } });
  assert.equal(fromEnv.status, 1, fromEnv.stdout + fromEnv.stderr);
  assert.match(fromEnv.stderr, /Refused: 3 due is more than --max-due 2/);
  const flagWins = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/media-expiry.mts", "--max-due", "3"],
    { cwd: WEB, encoding: "utf8", env: { ...jobEnv("dry-run"), BEACHHERO_MEDIA_EXPIRY_MAX_DUE: "2" } });
  assert.equal(flagWins.status, 0, flagWins.stdout + flagWins.stderr);
  assert.match(flagWins.stdout, /max-due 3\./);
  const review = job("dry-run", "--max-due", "2");
  assert.equal(review.status, 1);
  assert.match(review.stdout, /^Media expiry dry run inventory complete \(invocation none\): due 3 of \d+, would expire 3, refused \(max_due\)\. Nothing was deleted\.$/m,
    "a dry run refused by the tripwire still completes its inventory (for review)");
  for (const id of ids) assert.match(review.stdout, new RegExp(`Would expire ${id}`));
  const capped = job("apply", "--apply", "--max-due", "3", "--limit", "1", "--max-items", "2");
  assert.equal(capped.status, 0, capped.output);
  assert.match(capped.stdout, /Expired 2 item\(s\) in 2 batch\(es\).*1 more due for the next run/);
  assert.equal(await rowsLeft(ids), 1);
  assert.equal(job("apply", "--apply").status, 0);
  assert.equal(await rowsLeft(ids), 0);
  assert.notEqual(job("apply", "--apply", "--limit", "501").status, 0);
});

test("120 items due on one day are all deleted in one run, in batches of 50", { timeout: 120_000 }, async () => {
  const bulk = await stack.signIn("expiry-bulk");
  const admin = stack.client.admin();
  const ids: string[] = [];
  for (let i = 0; i < 120; i++) {
    const id = randomUUID();
    const path = `${bulk.id}/${id}.jpg`;
    await stack.operator.query(
      `insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at)
       values ($1, $2, 'pavones', '2026-11-21', 'photo', 'image/jpeg', $3, 'published', now())`, [id, bulk.id, path]);
    assert.ifError((await admin.storage.from("media").upload(path, photo, { contentType: "image/jpeg" })).error);
    ids.push(id);
  }
  await backdate(ids);
  const objects = await objectIds(ids);
  assert.equal(objects.length, 120);
  // 120 is more than the launch --max-due and more than half this library: the operator states the count.
  const run = job("apply", "--apply", "--accept-due=120");
  assert.equal(run.status, 0, run.output);
  assert.match(run.stdout, /Expired 120 item\(s\) in 3 batch\(es\), removed 120 file\(s\)\./);
  assert.equal(await rowsLeft(ids), 0);
  assert.ok(!objects.some(onDisk));
});

test("owner deletion, a moderator hide and an account deletion racing the job all end with files and rows gone", async () => {
  const leaver = await stack.signIn("expiry-leaver");
  const byOwner = await publishPhoto();
  const byModerator = await publishPhoto();
  const byAccount = await publishPhoto(leaver);
  const others = [await publishPhoto(), await publishPhoto(), await publishClip()];
  const all = [byOwner, byModerator, byAccount, ...others];
  // Enough live items that six due are not "more than half the library" (that rule has its own test).
  for (let i = 0; i < 4; i++) await publishPhoto();
  await backdate(all);
  const objects = await objectIds(all);
  const flows = (actor: Actor) => ({ rpc: (fn: string, args: Record<string, unknown>) => stack.db.account(actor.id).rpc(fn, args), store: stack.store });
  const [run, deleted, hidden, account] = await Promise.all([
    jobAsync("apply", "--apply", "--max-due", "100"),
    deleteMediaFlow(flows(owner), byOwner),
    hideMediaFlow(flows(moderator), byModerator, "Synthetic race"),
    deleteAccountAndMedia(stack.operator, stack.store, leaver.id),
  ]);
  assert.equal(run.status, 0, run.output);
  assert.ok(deleted.ok || deleted.error === "deleteRefused", JSON.stringify(deleted));
  void hidden;
  assert.equal(account.accountDeleted, true);
  // Whatever order they ran in, one more run leaves nothing.
  const after = job("apply", "--apply");
  assert.equal(after.status, 0, after.output);
  assert.equal(await rowsLeft(all), 0);
  assert.ok(!objects.some(onDisk));
  assert.equal((await stack.operator.query("select count(*)::int as n from storage.objects where id = any($1::uuid[])", [objects])).rows[0].n, 0);
});
