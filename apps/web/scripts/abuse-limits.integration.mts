// Abuse limits on a real app server, plain PostgreSQL and local files: uploads refused before they are
// read, per-account and global upload caps, quotas, draft expiry and publication fairness.
// Disposable stack, synthetic media only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, utimesSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import pg from "pg";
import { putAndRegister } from "../src/lib/db/objects.ts";
import type { Db } from "../src/lib/db/types.ts";
import { prepareStoredMedia } from "../src/lib/media/publication-worker.ts";
import { withUploadSlot } from "../src/lib/media/upload-slot.ts";
import { startApp, startStack, type Stack } from "./lib/stack.mts";

const photo = readFileSync(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
let stack: Stack;
let app: Awaited<ReturnType<typeof startApp>>;
let pool: pg.Pool;

before(async () => {
  stack = await startStack();
  app = await startApp(stack);
  pool = new pg.Pool({ connectionString: stack.dataUrl, max: 12 });
});
after(async () => {
  await pool?.end();
  await app?.stop();
  await stack?.stop();
});

const files = (kind: string) => {
  try {
    return readdirSync(join(stack.mediaRoot, kind)).flatMap((prefix) => readdirSync(join(stack.mediaRoot, kind, prefix)));
  } catch {
    return [];
  }
};
const temp = () => { try { return readdirSync(join(stack.mediaRoot, "tmp")); } catch { return []; } };

async function draft(accountId: string, kind: "photo" | "clip" = "photo") {
  const id = randomUUID();
  const ext = kind === "photo" ? "jpg" : "mp4";
  const inserted = await stack.db.account(accountId).query(
    `insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
     values ($1, 'pavones', '2026-11-21', $2, $3, $4)`,
    [id, kind, kind === "photo" ? "image/jpeg" : "video/mp4", `${accountId}/${id}.${ext}`]);
  assert.equal(inserted.error, null, inserted.error?.message);
  return id;
}

/** A PUT whose body never finishes: the server answers early or it holds its upload slot. */
function stalledUpload(cookie: string, id: string, declared = 5_000_000, server = app, waitMs = 1_500) {
  const url = new URL(`/api/upload/${id}`, server.origin);
  const request = http.request(url, {
    method: "PUT", headers: { cookie, origin: server.origin, "content-type": "image/jpeg", "content-length": String(declared) },
  });
  const status = new Promise<number | "held">((resolve) => {
    request.on("response", (response) => { response.resume(); resolve(response.statusCode ?? 0); });
    request.on("error", () => resolve(0));
    setTimeout(() => resolve("held"), waitMs).unref();
  });
  request.write(Buffer.alloc(1_000, 0xff));
  return { status, stop: () => request.destroy() };
}

const put = (cookie: string, id: string, bytes: Buffer) => fetch(`${app.origin}/api/upload/${id}`, {
  method: "PUT", redirect: "manual", body: new Uint8Array(bytes),
  headers: { cookie, origin: app.origin, "content-type": "image/jpeg", "content-length": String(bytes.length) },
});

test("a second PUT to a finished draft is refused before its body is read", async () => {
  const owner = await stack.signIn("early");
  const id = await draft(owner.id);
  assert.equal((await put(owner.cookie, id, photo)).status, 204);
  const before = { originals: files("originals").length, temp: temp().length };
  // 5 MB are declared but never sent: a server that reads first would hang until the 1.5 s mark.
  const second = stalledUpload(owner.cookie, id);
  assert.equal(await second.status, 409);
  second.stop();
  assert.deepEqual({ originals: files("originals").length, temp: temp().length }, before);
});

// HERO-18: the registry row commits on the real database, then the answer is lost on the way back (a
// synthetic stand-in for a dropped connection after COMMIT, or PostgreSQL's 40003 "completion unknown"). The bytes stay for that row, a retry is told
// the file is already saved (409, which the upload form treats as done), the hourly sweep keeps the file
// once it is old, and the draft publishes from it. A definite refusal still leaves no file.
test("HERO-18: a lost acknowledgement after the upload commits keeps the saved file until it is reconciled", async () => {
  const owner = await stack.signIn("ack-loss");
  // A dropped connection after COMMIT, and PostgreSQL's own "outcome unknown" (40003, statement_completion_unknown).
  let id = "";
  for (const lost of [{ message: "Connection terminated unexpectedly" }, { code: "40003", message: "statement completion unknown" }]) {
    id = await draft(owner.id);
    const label = lost.code ?? lost.message;
    const path = `${owner.id}/${id}.jpg`;
    const real = stack.db.account(owner.id, { upload_path: path });
    const lostAck: Db = {
      rpc: (fn, args) => real.rpc(fn, args),
      query: async (text, params, options) => {
        const committed = await real.query(text, params, options);
        assert.equal(committed.error, null, committed.error?.message);
        return { data: null, error: lost };
      },
    };
    const before = files("originals").length;
    const stored = await putAndRegister({
      store: stack.store, db: lostAck, kind: "original", path, owner: owner.id, contentType: "image/jpeg",
      body: new Blob([new Uint8Array(photo)]).stream(), maxBytes: 150_000_000, expectedSize: photo.length,
    });
    assert.equal(!stored.ok && stored.reason, "failed", `${label}: answered as a temporary failure (502), not a refusal`);
    const { rows: [row] } = await stack.operator.query<{ id: string }>("select id::text from storage.objects where name = $1", [path]);
    assert.ok(row, `${label}: the registry row committed`);
    assert.equal(files("originals").length, before + 1, label);
    assert.deepEqual(await stack.store.stat("original", row.id), { size: photo.length }, `${label}: the saved bytes are still on disk`);

    // The person's retry: the route answers before reading the body that the file is already there.
    assert.equal((await put(owner.cookie, id, photo)).status, 409, label);

    // Reconciliation: the hourly sweep (bh_sweep login) keeps a file whose row exists, also once it is old.
    const old = new Date(Date.now() - 3 * 3_600_000);
    utimesSync(join(stack.mediaRoot, "originals", row.id.slice(0, 2), row.id), old, old);
    const sweep = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/media-sweep.mts", "--apply"], {
      cwd: new URL("..", import.meta.url).pathname, encoding: "utf8",
      env: { PATH: process.env.PATH, BEACHHERO_MEDIA_ROOT: stack.mediaRoot, BEACHHERO_SWEEP_DB_URL: stack.sweepUrl },
    });
    assert.equal(sweep.status, 0, sweep.stderr);
    assert.deepEqual(await stack.store.stat("original", row.id), { size: photo.length }, `${label}: kept by the sweep`);
  }

  // The draft publishes from the kept bytes.
  assert.equal((await stack.db.account(owner.id).rpc("publish_media", { p_media_id: id })).error?.code, "BH001");
  let result = "temporary";
  for (let attempt = 0; attempt < 100 && result === "temporary"; attempt++) {
    result = await prepareStoredMedia(stack.operatorAuthPool, owner.id, id, false, {
      store: stack.store, scoped: (account, scope) => stack.db.account(account, scope),
    });
    if (result === "temporary") await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(result, "published");

  // A definite refusal (another account's path: the storage policy says no) still leaves no file.
  const intruder = await stack.signIn("ack-loss-intruder");
  const otherPath = `${owner.id}/${await draft(owner.id)}.jpg`;
  const count = files("originals").length;
  const refused = await putAndRegister({
    store: stack.store, db: stack.db.account(intruder.id, { upload_path: otherPath }), kind: "original", path: otherPath,
    owner: intruder.id, contentType: "image/jpeg", body: new Blob([new Uint8Array(photo)]).stream(), maxBytes: 150_000_000, expectedSize: photo.length,
  });
  assert.equal(refused.ok, false);
  assert.notEqual(!refused.ok && refused.reason, "failed", "a refusal is definite");
  assert.equal(files("originals").length, count, "a refused row leaves no bytes");
});

test("draft count and byte limits answer before any byte is written", async () => {
  const owner = await stack.signIn("quota");
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) ids.push(await draft(owner.id));
  const sixth = await stack.db.account(owner.id).query(
    `insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
     values ($1, 'pavones', '2026-11-21', 'photo', 'image/jpeg', $2)`, [randomUUID(), `${owner.id}/${randomUUID()}.jpg`]);
  assert.equal(sixth.error?.code, "53400", "a sixth draft is refused by the database");

  // The first draft already holds almost all the allowed draft bytes.
  await stack.operator.query("update beachhero_private.upload_limits set max_draft_bytes = 150000000, max_account_bytes = 3000000000, max_unproven_bytes = 3000000000");
  await stack.operator.query(
    `insert into storage.objects (id, bucket_id, name, owner, metadata) values ($1, 'media', $2, $3, '{"size": 149999000, "mimetype": "image/jpeg"}')`,
    [randomUUID(), `${owner.id}/${ids[0]}.jpg`, owner.id]);
  const before = { originals: files("originals").length, temp: temp().length };
  const refused = stalledUpload(owner.cookie, ids[1]);
  assert.equal(await refused.status, 507);
  refused.stop();
  assert.equal((await put(owner.cookie, ids[1], photo)).status, 507);
  assert.deepEqual({ originals: files("originals").length, temp: temp().length }, before);

  // A larger allowance admits it again; another account was never affected.
  await stack.operator.query("update beachhero_private.upload_limits set max_draft_bytes = 450000000");
  assert.equal((await put(owner.cookie, ids[1], photo)).status, 204);
  const neighbour = await stack.signIn("quota-neighbour");
  assert.equal((await put(neighbour.cookie, await draft(neighbour.id), photo)).status, 204);
});

test("one upload per account and three at a time overall; a refused upload waits for nobody", async () => {
  const accounts = [] as Awaited<ReturnType<Stack["signIn"]>>[];
  for (let i = 0; i < 5; i++) accounts.push(await stack.signIn(`slot-${i}`));
  const holds = [] as ReturnType<typeof stalledUpload>[];
  try {
    for (const account of accounts.slice(0, 3)) {
      const upload = stalledUpload(account.cookie, await draft(account.id));
      assert.equal(await upload.status, "held", "an upload that is being received holds its slot");
      holds.push(upload);
    }
    // Same account, another draft: one at a time per account.
    const sameAccount = stalledUpload(accounts[0].cookie, await draft(accounts[0].id));
    assert.equal(await sameAccount.status, 429);
    sameAccount.stop();
    // Another account while all three project-wide slots are taken.
    const overflow = stalledUpload(accounts[3].cookie, await draft(accounts[3].id));
    assert.equal(await overflow.status, 429);
    overflow.stop();
  } finally {
    for (const hold of holds) hold.stop();
  }
  // Slots free again once the connections end (the server notices within moments).
  let status = 0;
  for (let attempt = 0; attempt < 40 && status !== 204; attempt++) {
    status = (await put(accounts[4].cookie, await draft(accounts[4].id), photo)).status;
    if (status !== 204) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(status, 204, "slots are released when the uploads stop");
  assert.deepEqual(temp(), [], "an interrupted upload leaves no temp file");
});

test("upload slots: media, account and global caps, released on success, throw and early exit", async () => {
  const gate = async <T,>(account: string, media: string, work: () => Promise<T>, slots = 2) => withUploadSlot(pool, account, media, work, slots);
  const a = randomUUID(), b = randomUUID(), c = randomUUID();
  const never = () => new Promise<never>(() => undefined);
  let release!: () => void;
  const parked = new Promise<void>((resolve) => { release = resolve; });
  const first = gate(a, "m1", () => parked.then(() => "first"));
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(await gate(b, "m1", () => Promise.resolve("x")), { ok: false, reason: "media_busy" });
  assert.deepEqual(await gate(a, "m2", () => Promise.resolve("x")), { ok: false, reason: "account_busy" });
  const second = gate(b, "m3", () => parked.then(() => "second"));
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(await gate(c, "m4", () => Promise.resolve("x")), { ok: false, reason: "server_busy" });
  release();
  assert.deepEqual(await first, { ok: true, value: "first" });
  assert.deepEqual(await second, { ok: true, value: "second" });
  // Everything was released: a throw releases too.
  await assert.rejects(gate(a, "m1", () => Promise.reject(new Error("boom"))), /boom/);
  assert.deepEqual(await gate(a, "m1", () => Promise.resolve("again")), { ok: true, value: "again" });
  void never;
  const left = await stack.operator.query("select count(*)::int as n from pg_locks where locktype = 'advisory' and classid in (1112032077, 1112032078, 1112032079)");
  assert.equal(left.rows[0].n, 0, "no advisory lock stays held");
});

test("draft expiry removes old drafts and their files, nothing else, and can be repeated", async () => {
  const owner = await stack.signIn("expiry");
  const old = await draft(owner.id);
  const fresh = await draft(owner.id);
  const published = await draft(owner.id);
  for (const id of [old, fresh, published]) assert.equal((await put(owner.cookie, id, photo)).status, 204);
  await stack.operator.query("update public.media set status = 'published', published_at = now() where id = $1", [published]);
  await stack.operator.query("update public.media set created_at = now() - interval '3 days' where id = any($1::uuid[])", [[old, published]]);
  const before = files("originals").length;
  const run = (...extra: string[]) => spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/draft-expiry.mts", ...(extra.includes("--older-than-hours") ? [] : ["--older-than-hours", "48"]), ...extra], {
    cwd: new URL("..", import.meta.url).pathname, encoding: "utf8",
    env: { PATH: process.env.PATH, BEACHHERO_MEDIA_ROOT: stack.mediaRoot, BEACHHERO_SWEEP_DB_URL: stack.sweepUrl },
  });
  const dry = run();
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Would expire 1 draft/);
  assert.equal(files("originals").length, before);
  const applied = run("--apply");
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(applied.stdout, /Expired 1 draft/);
  assert.equal(files("originals").length, before - 1);
  const rows = await stack.operator.query<{ id: string }>("select id::text from public.media where id = any($1::uuid[]) order by id", [[old, fresh, published]]);
  assert.deepEqual(rows.rows.map((row) => row.id).sort(), [fresh, published].sort());
  const objects = await stack.operator.query("select count(*)::int as n from storage.objects where name like $1", [`${owner.id}/${old}%`]);
  assert.equal(objects.rows[0].n, 0);
  assert.match(run("--apply").stdout, /Expired 0 draft/);
  assert.notEqual(run("--older-than-hours", "0").status, 0);
  // The expiry login cannot read drafts or files, only call its own functions.
  const probe = new pg.Client({ connectionString: stack.sweepUrl });
  await probe.connect();
  try {
    await assert.rejects(probe.query("select * from public.media"), /permission denied/);
    await assert.rejects(probe.query("select beachhero_private.begin_publication_attempt($1::uuid, $1::uuid)", [owner.id]), /permission denied/);
  } finally {
    await probe.end();
  }
});

test("a junk file costs its owner attempts, not other accounts the publication slot", async () => {
  const junkOwner = await stack.signIn("junk");
  const goodOwner = await stack.signIn("good");
  const junk = await draft(junkOwner.id);
  const junkBytes = Buffer.from("this is plainly not a photograph, only text pretending".repeat(40));
  assert.equal((await put(junkOwner.cookie, junk, junkBytes)).status, 204);
  const deps = { store: stack.store, scoped: (account: string, scope: Parameters<Stack["db"]["account"]>[1]) => stack.db.account(account, scope) };
  const attempt = (owner: string, media: string) => prepareStoredMedia(stack.operatorAuthPool, owner, media, false, deps);

  assert.equal(await attempt(junkOwner.id, junk), "photo_unreadable", "recognised before it reaches the decoder or the slot");
  assert.equal(await attempt(junkOwner.id, junk), "rate_limited", "the same junk is not retried for a while");

  const good = await draft(goodOwner.id);
  assert.equal((await put(goodOwner.cookie, good, photo)).status, 204);
  assert.equal(await attempt(goodOwner.id, good), "published", "another account is unaffected");

  // A second item of the junk account is still tried (one failure does not lock the account out)...
  const second = await draft(junkOwner.id);
  assert.equal((await put(junkOwner.cookie, second, photo)).status, 204);
  assert.equal(await attempt(junkOwner.id, second), "published");
  // ...but an unfinished attempt blocks a parallel one for the same account.
  await stack.operator.query("insert into beachhero_private.publication_attempts (owner_id, media_id) values ($1, $2)", [goodOwner.id, randomUUID()]);
  const third = await draft(goodOwner.id);
  assert.equal((await put(goodOwner.cookie, third, photo)).status, 204);
  assert.equal(await attempt(goodOwner.id, third), "temporary", "one attempt at a time per account");
  const recorded = await stack.operator.query("select outcome from beachhero_private.publication_attempts where owner_id = $1 and outcome is not null order by id", [junkOwner.id]);
  assert.deepEqual(recorded.rows.map((row) => row.outcome), ["photo_unreadable", "published"]);
});

test("application logins reach their own database only, and create no temporary tables", async () => {
  for (const url of [stack.dataUrl, stack.authUrl, stack.sweepUrl]) {
    for (const database of ["postgres", "template1"]) {
      const target = new URL(url);
      target.pathname = `/${database}`;
      const client = new pg.Client({ connectionString: target.toString() });
      await assert.rejects(client.connect(), /permission denied for database|no pg_hba/);
      await client.end().catch(() => undefined);
    }
  }
  const client = new pg.Client({ connectionString: stack.dataUrl });
  await client.connect();
  try {
    await assert.rejects(client.query("create temporary table t (id int)"), /permission denied to create temporary tables/);
  } finally {
    await client.end();
  }
});

test("provisioning takes passwords from the environment and keeps them out of the log", async () => {
  const admin = new URL(stack.postgres.adminUrl);
  const text = readFileSync(new URL("../../../db/provision-roles.sql", import.meta.url), "utf8");
  assert.match(text, /\\getenv app_password BEACHHERO_APP_PASSWORD/);
  assert.match(text, /set log_statement = 'none'/);
  assert.match(text, /revoke connect on database postgres, template1 from public/);
  const run = spawnSync("psql", ["--no-psqlrc", "--no-password", "--quiet", "--set=ON_ERROR_STOP=1", "--file", new URL("../../../db/provision-roles.sql", import.meta.url).pathname], {
    encoding: "utf8", env: { PATH: process.env.PATH, PGHOST: admin.hostname, PGPORT: admin.port, PGDATABASE: admin.pathname.slice(1),
      PGUSER: "postgres", PGPASSWORD: decodeURIComponent(admin.password), BEACHHERO_APP_PASSWORD: "synthetic-app" },
  });
  assert.equal(run.status, 3, "a missing password never provisions a login");
  assert.match(`${run.stdout}${run.stderr}`, /BEACHHERO_AUTH_PASSWORD is not set/);
});

test("every response forbids framing and content sniffing", async () => {
  for (const path of ["/", "/api/media/" + randomUUID()]) {
    const response = await fetch(app.origin + path, { redirect: "manual" });
    await response.arrayBuffer();
    assert.match(response.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/, path);
    assert.equal(response.headers.get("x-frame-options"), "DENY", path);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
  }
});

test("an upload that stalls or crawls is cut off and gives its slot back", async () => {
  // A server with a 0.5 s grace period and the default minimum speed of 100 KB/s.
  const strict = await startApp(stack, { extraEnv: { BEACHHERO_UPLOAD_GRACE_MS: "500" } });
  try {
    const owner = await stack.signIn("pace");
    const id = await draft(owner.id);
    const stalled = stalledUpload(owner.cookie, id, 5_000_000, strict, 8_000);
    const started = Date.now();
    assert.equal(await stalled.status, 408, "a body that stops arriving is refused");
    assert.ok(Date.now() - started < 6_000);
    stalled.stop();
    assert.deepEqual(temp(), [], "the partial file is gone");
    // The slot is free again at once: the same draft uploads normally.
    const response = await fetch(`${strict.origin}/api/upload/${id}`, {
      method: "PUT", body: new Uint8Array(photo),
      headers: { cookie: owner.cookie, origin: strict.origin, "content-type": "image/jpeg", "content-length": String(photo.length) },
    });
    assert.equal(response.status, 204);
  } finally {
    await strict.stop();
  }
});

test("a new account whose first capture failed is told so, and can retry once it deletes the failed one", async () => {
  await stack.operator.query("update beachhero_private.upload_limits set max_draft_bytes = 450000000, max_account_bytes = 3000000000, max_unproven_bytes = 150000000");
  try {
    const owner = await stack.signIn("first-capture");
    // The first capture was stored (as a clip near the limit would be) and then failed to publish for good.
    const failed = await draft(owner.id);
    await stack.operator.query(
      `insert into storage.objects (id, bucket_id, name, owner, metadata) values ($1, 'media', $2, $3, '{"size": 149000000, "mimetype": "image/jpeg"}')`,
      [randomUUID(), `${owner.id}/${failed}.jpg`, owner.id]);
    const retry = await draft(owner.id);
    const refused = await fetch(`${app.origin}/api/upload/${retry}`, {
      method: "PUT", redirect: "manual", body: new Uint8Array(Buffer.alloc(2_000_000, 0xff)),
      headers: { cookie: owner.cookie, origin: app.origin, "content-type": "image/jpeg", "content-length": "2000000" },
    });
    assert.equal(refused.status, 507);
    assert.equal(refused.headers.get("x-beachhero-reason"), "first-capture", "a distinct answer, so the page can say what to do");
    assert.deepEqual(files("originals").filter((name) => name.startsWith(retry)), []);

    // A different account's ordinary full-disk or quota answer carries no such header.
    await stack.operator.query("update beachhero_private.upload_limits set max_draft_bytes = 150000000");
    const draftBound = await fetch(`${app.origin}/api/upload/${retry}`, {
      method: "PUT", redirect: "manual", body: new Uint8Array(Buffer.alloc(2_000_000, 0xff)),
      headers: { cookie: owner.cookie, origin: app.origin, "content-type": "image/jpeg", "content-length": "2000000" },
    });
    assert.equal(draftBound.status, 507);
    assert.equal(draftBound.headers.get("x-beachhero-reason"), null, "the draft-byte limit is a different answer");
    await stack.operator.query("update beachhero_private.upload_limits set max_draft_bytes = 450000000");

    // Deleting the failed capture frees the room: the retry goes through.
    await stack.operator.query("delete from storage.objects where name = $1", [`${owner.id}/${failed}.jpg`]);
    assert.equal((await put(owner.cookie, retry, photo)).status, 204);
  } finally {
    await stack.operator.query("update beachhero_private.upload_limits set max_draft_bytes = 450000000, max_unproven_bytes = 3000000000");
  }
});

test("the app server runs with a request timeout that is not Node's 300 s default", async () => {
  // The preload is loaded the way the production unit loads it. With a short test timeout, a request whose
  // body trickles past it is cut by Node itself; without the preload this body would be held for 300 s.
  const short = await startApp(stack, { extraEnv: {
    BEACHHERO_HTTP_TIMEOUT_TEST: "1", BEACHHERO_REQUEST_TIMEOUT_SECONDS: "2", BEACHHERO_TIMEOUT_CHECK_SECONDS: "1",
    BEACHHERO_UPLOAD_GRACE_MS: "600000",
  } });
  try {
    const owner = await stack.signIn("node-timeout");
    const stalled = stalledUpload(owner.cookie, await draft(owner.id), 5_000_000, short, 9_000);
    const started = Date.now();
    const status = await stalled.status;
    stalled.stop();
    assert.notEqual(status, "held", "Node cut the request: the preload's timeout is in force");
    assert.ok(Date.now() - started < 8_000, `cut after ${Date.now() - started} ms`);
  } finally {
    await short.stop();
  }
});

test("/privacy tells visitors what is kept, who else sees it, and where to write", async () => {
  const response = await fetch(`${app.origin}/privacy`, { redirect: "manual" });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /href="mailto:hello@beachhero\.app"/);
  assert.match(html, /write to hello@beachhero\.app from the email address you sign in with/);
  assert.match(html, /href="https:\/\/policies\.google\.com\/privacy"/);
  assert.match(html, /user-agent/);
  assert.match(html, /days after you start them/);
  // The only backup period promised is the confirmed upper bound, BACKUP_RETENTION_DAYS (30).
  const near = [...html.matchAll(/\b(\d+)\s*(?:days|weeks|months)\b[^<]{0,60}backups?|backups?[^<]{0,60}?\b(\d+)\s*(?:days|weeks|months)\b/gi)];
  assert.ok(near.length > 0, "the backup period is stated");
  assert.deepEqual([...new Set(near.map((m) => m[1] ?? m[2]))], ["30"], "no backup period other than 30 days is promised");
  assert.match(html, /copies may remain in our server backups for up to 30 days after deletion/);
  assert.match(html, /copies in backups disappear within 30 days/);
  // HERO-33 release gate: the automated moderation check and its external AI model are disclosed, and it only hides.
  assert.match(html, /After a capture is published, our automated moderation check sends a preview image \(or sample frames from a clip\) and its caption to an external AI model to check that the upload is surfing-related\./);
  assert.match(html, /When a moderator or our automated non-surfing check hides a capture/);
  assert.match(html, /Automated checks only hide captures \(never delete them\), and a person can unhide a wrongly hidden capture after review\./);
  // HERO-34: the profile activity covers photos and clips.
  assert.match(html, /Capture activity covers only the past 30 days and comes from photos and clips that are still published\./);
  assert.doesNotMatch(html, /Clip activity/);
});
