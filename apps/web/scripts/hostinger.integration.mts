// End to end on plain PostgreSQL and local files: real app server, real policies, real files.
// Draft upload over HTTP -> private to its owner -> publication worker -> public delivery with
// ranges -> moderator hide -> owner deletion, checking the registry rows and the files at each step.
// Disposable Docker PostgreSQL, loopback app, synthetic media only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { deleteMediaFlow } from "../src/lib/media/delete.ts";
import { hideMediaFlow } from "../src/lib/media/hide.ts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import pg from "pg";
import { prepareStoredMedia } from "../src/lib/media/publication-worker.ts";
import { startApp, startStack, type Stack } from "./lib/stack.mts";

const photo = readFileSync(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
let stack: Stack;
let app: Awaited<ReturnType<typeof startApp>>;
let owner: Awaited<ReturnType<Stack["signIn"]>>;
let other: typeof owner;
let moderator: typeof owner;

const mediaId = randomUUID();
const path = () => `${owner.id}/${mediaId}.jpg`;
const files = (kind: string) => {
  const root = join(stack.mediaRoot, kind);
  try {
    return readdirSync(root).flatMap((prefix) => readdirSync(join(root, prefix)));
  } catch {
    return [];
  }
};

function request(pathname: string, init: RequestInit & { cookie?: string } = {}) {
  const { cookie, headers, ...rest } = init;
  return fetch(app.origin + pathname, {
    redirect: "manual", ...rest,
    headers: { ...(cookie ? { cookie } : {}), ...(headers as Record<string, string>) },
  });
}

const upload = (cookie: string | undefined, id: string, bytes: Buffer, type = "image/jpeg") =>
  request(`/api/upload/${id}`, {
    method: "PUT", cookie, body: new Uint8Array(bytes),
    headers: { "content-type": type, "content-length": String(bytes.length), origin: app.origin },
  });

before(async () => {
  stack = await startStack();
  app = await startApp(stack);
  owner = await stack.signIn("photographer");
  other = await stack.signIn("other");
  moderator = await stack.signIn("moderator", { moderator: true });
});

after(async () => {
  await app?.stop();
  await stack?.stop();
});

test("a draft is private and its bytes arrive as one registered, immutable file", async () => {
  const inserted = await stack.db.account(owner.id).query(
    `insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path, caption)
     values ($1, 'pavones', '2026-11-21', 'photo', 'image/jpeg', $2, 'Synthetic')`, [mediaId, path()]);
  assert.equal(inserted.error, null, inserted.error?.message);

  // Nobody else may upload to it, nothing without a session may, and the declared type must match.
  assert.equal((await upload(undefined, mediaId, photo)).status, 401);
  assert.equal((await upload(other.cookie, mediaId, photo)).status, 404);
  assert.equal((await upload(owner.cookie, mediaId, photo, "image/png")).status, 404, "the type must match the draft");
  assert.deepEqual(files("originals"), []);

  assert.equal((await upload(owner.cookie, mediaId, photo)).status, 204);
  assert.equal(files("originals").length, 1);
  // Bytes cannot be replaced.
  assert.equal((await upload(owner.cookie, mediaId, photo)).status, 409);
  assert.equal(files("originals").length, 1);

  const rows = await stack.operator.query(
    "select id, version, metadata from storage.objects where bucket_id = 'media' and name = $1", [path()]);
  assert.equal(rows.rowCount, 1);
  assert.equal(rows.rows[0].version, rows.rows[0].id);
  assert.equal(rows.rows[0].metadata.size, photo.length);
  assert.equal(rows.rows[0].metadata.mimetype, "image/jpeg");
  assert.equal(statSync(join(stack.mediaRoot, "originals", rows.rows[0].id.slice(0, 2), rows.rows[0].id)).size, photo.length);
});

test("only the owner reads a draft; everyone else gets the same 404", async () => {
  const mine = await request(`/api/media/${mediaId}`, { cookie: owner.cookie });
  assert.equal(mine.status, 200);
  assert.deepEqual(Buffer.from(await mine.arrayBuffer()), photo);
  for (const cookie of [undefined, other.cookie]) {
    const denied = await request(`/api/media/${mediaId}`, { cookie });
    assert.equal(denied.status, 404);
  }
  const unknown = await request(`/api/media/${randomUUID()}`, { cookie: owner.cookie });
  assert.equal(unknown.status, 404);
});

test("publication stores a validated public copy; delivery serves it, never the original", async () => {
  const draft = stack.db.account(owner.id);
  const first = await draft.rpc("publish_media", { p_media_id: mediaId });
  assert.equal(first.error?.code, "BH001", "a public copy must be prepared first");
  const result = await prepareStoredMedia(stack.operatorAuthPool, owner.id, mediaId, false, {
    store: stack.store, scoped: (account, scope) => stack.db.account(account, scope),
  });
  assert.equal(result, "published");
  assert.equal(files("renditions").length, 1);
  const done = await draft.rpc("publish_media", { p_media_id: mediaId });
  assert.equal(done.data, "already_published");

  const whole = await request(`/api/media/${mediaId}`);
  assert.equal(whole.status, 200);
  const body = Buffer.from(await whole.arrayBuffer());
  assert.notDeepEqual(body, photo, "the public copy is a re-encoded rendition, not the original upload");
  assert.equal(whole.headers.get("accept-ranges"), "bytes");
  const etag = whole.headers.get("etag");
  assert.ok(etag);

  const part = await request(`/api/media/${mediaId}`, { headers: { range: "bytes=10-99" } });
  assert.equal(part.status, 206);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), body.subarray(10, 100));
  // A range tied to the validator it was made against is honoured; a stale one gets the whole file.
  const same = await request(`/api/media/${mediaId}`, { headers: { range: "bytes=0-9", "if-range": etag } });
  assert.equal(same.status, 206);
  const stale = await request(`/api/media/${mediaId}`, { headers: { range: "bytes=0-9", "if-range": '"' + "a".repeat(32) + '"' } });
  assert.equal(stale.status, 200);
  assert.equal((await request(`/api/media/${mediaId}?preview=card`)).status, 200);
});

test("a moderator hide ends new requests at once and moves both files out of the live tree", async () => {
  const client = { rpc: (fn: string, args: Record<string, unknown>) => stack.db.account(moderator.id).rpc(fn, args), store: stack.store };
  assert.deepEqual(await hideMediaFlow(client, mediaId, "synthetic moderation test"), { ok: true, result: "hidden" });
  assert.equal((await request(`/api/media/${mediaId}`)).status, 404);
  assert.equal((await request(`/api/media/${mediaId}`, { cookie: other.cookie })).status, 404);
  assert.deepEqual(files("originals"), []);
  assert.deepEqual(files("renditions"), []);
  const left = readdirSync(join(stack.mediaRoot, "quarantine"));
  assert.deepEqual(left.sort(), ["original", "rendition"]);
  // Repeating the hide finishes nothing new and reports the same state.
  assert.deepEqual(await hideMediaFlow(client, mediaId, "synthetic moderation test"), { ok: true, result: "already_hidden" });
});

test("owner deletion removes every file and the registry rows, and is repeatable", async () => {
  const client = { rpc: (fn: string, args: Record<string, unknown>) => stack.db.account(owner.id).rpc(fn, args), store: stack.store };
  assert.deepEqual(await deleteMediaFlow(client, mediaId), { ok: true, result: "deleted" });
  assert.deepEqual(readdirSync(join(stack.mediaRoot, "quarantine", "original")), []);
  assert.deepEqual(readdirSync(join(stack.mediaRoot, "quarantine", "rendition")), []);
  const left = await stack.operator.query("select count(*)::int as n from storage.objects where bucket_id = 'media'");
  assert.equal(left.rows[0].n, 0);
  assert.equal((await stack.operator.query("select count(*)::int as n from public.media where id = $1", [mediaId])).rows[0].n, 0);
  assert.deepEqual(await deleteMediaFlow(client, mediaId), { ok: true, result: "already_deleted" });
});

test("operator account deletion removes the account's files, rows and sign-in, and can be repeated", async () => {
  const leaver = await stack.signIn("leaver");
  const id = randomUUID();
  const draftPath = `${leaver.id}/${id}.jpg`;
  const made = await stack.db.account(leaver.id).query(
    `insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
     values ($1, 'pavones', '2026-11-21', 'photo', 'image/jpeg', $2)`, [id, draftPath]);
  assert.equal(made.error, null, made.error?.message);
  assert.equal((await upload(leaver.cookie, id, photo)).status, 204);
  assert.equal(files("originals").length, 1);

  const report = await deleteAccountAndMedia(stack.operator, stack.store, leaver.id);
  assert.deepEqual(report, { mediaRows: 1, filesRemoved: 1, accountDeleted: true });
  assert.deepEqual(files("originals"), []);
  const rows = await stack.operator.query(
    "select (select count(*) from storage.objects where name like $1::text || '/%')::int as objects, (select count(*) from public.media where owner_id = $1::uuid)::int as media", [leaver.id]);
  assert.deepEqual(rows.rows[0], { objects: 0, media: 0 });
  assert.equal((await request("/me", { cookie: leaver.cookie })).status, 307, "the old session no longer opens a signed-in page");
  assert.equal((await upload(leaver.cookie, randomUUID(), photo)).status, 401);
  assert.deepEqual(await deleteAccountAndMedia(stack.operator, stack.store, leaver.id), { mediaRows: 0, filesRemoved: 0, accountDeleted: false });
});

test("the sweep script, as its own limited login, removes only old files that no registry row names", async () => {
  const { spawnSync } = await import("node:child_process");
  const { utimesSync } = await import("node:fs");
  const known = await stack.signIn("sweep");
  const id = randomUUID();
  await stack.db.account(known.id).query(
    `insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
     values ($1, 'pavones', '2026-11-21', 'photo', 'image/jpeg', $2)`, [id, `${known.id}/${id}.jpg`]);
  assert.equal((await upload(known.cookie, id, photo)).status, 204);
  // A crash between writing the bytes and registering them leaves exactly this.
  const orphan = randomUUID();
  await stack.store.put("original", orphan, new Blob([photo]).stream(), { maxBytes: photo.length });
  const old = new Date(Date.now() - 3 * 3_600_000);
  for (const name of readdirSync(join(stack.mediaRoot, "originals"))) {
    for (const file of readdirSync(join(stack.mediaRoot, "originals", name))) utimesSync(join(stack.mediaRoot, "originals", name, file), old, old);
  }
  assert.equal(files("originals").length, 2);
  const sweep = (...extra: string[]) => spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/media-sweep.mts", ...extra], {
    cwd: new URL("..", import.meta.url).pathname, encoding: "utf8",
    env: { PATH: process.env.PATH, BEACHHERO_MEDIA_ROOT: stack.mediaRoot, BEACHHERO_SWEEP_DB_URL: stack.sweepUrl },
  });
  const dry = sweep("--older-than-minutes", "60");
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(files("originals").length, 2, "a dry run removes nothing");
  const applied = sweep("--older-than-minutes", "60", "--apply");
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(files("originals").length, 1, "only the registered file stays");
  assert.ok(!files("originals").includes(orphan));
  assert.equal((await request(`/api/media/${id}`, { cookie: known.cookie })).status, 200);
  // The sweeper login cannot read the registry itself, only ask about one id.
  const registered = await stack.operator.query<{ id: string }>("select id::text as id from storage.objects where name = $1", [`${known.id}/${id}.jpg`]);
  const probe = new pg.Client({ connectionString: stack.sweepUrl });
  await probe.connect();
  try {
    assert.equal((await probe.query("select beachhero_private.media_object_registered($1::uuid) as r", [registered.rows[0].id])).rows[0].r, true);
    await assert.rejects(probe.query("select * from storage.objects"), /permission denied/);
  } finally {
    await probe.end();
  }
});
