// HERO-33 Phase 2 (SCOPE §11.1): a deterministic stress run of hide, unhide and owner delete against the
// production build of the app, plain PostgreSQL and local files. No AI model is involved. Uploads go
// through the app's own route and the publication worker; the operator tool runs as a child process;
// and every hide/unhide/delete interleaving that matters is forced with barriers in the in-process flows
// (Reviewer S4), so each one runs for certain on every run instead of by timing luck.
// Disposable stack, synthetic accounts and synthetic media only. Set BEACHHERO_STRESS_REPORT to a file
// path to receive the run's counts and durations as JSON.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { deleteMediaFlow, type DeleteClient } from "../src/lib/media/delete.ts";
import { hideMediaFlow, type HideClient } from "../src/lib/media/hide.ts";
import { prepareStoredMedia } from "../src/lib/media/publication-worker.ts";
import { storagePathFor } from "../src/lib/media/rules.ts";
import { unhideMediaFlow, type UnhideClient } from "../src/lib/media/unhide.ts";
import { createObjectStore, type ObjectKind } from "../src/lib/storage/object-store.ts";
import { hide as operatorHide, unhide as operatorUnhide } from "./lib/moderate-media.mts";
import { startApp, startStack, type Stack } from "./lib/stack.mts";

const photoBytes = readFileSync(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
const clipBytes = readFileSync(new URL("./fixtures/synthetic-clip.mp4", import.meta.url));
const WEB = new URL("..", import.meta.url).pathname;
const BEACH = "dominical";
const DATE = "2026-11-28";
const NOT_SURF = "Not surfing related.";
type Actor = Awaited<ReturnType<Stack["signIn"]>>;
type Kind = "photo" | "clip";

let stack: Stack;
let app: Awaited<ReturnType<typeof startApp>>;
let owners: Actor[];
let moderator: Actor;
const started = Date.now();
const counts = { items: 0, uploads: 0, busyRefusals: 0, publications: 0, httpRequests: 0, readerRequests: 0, cliRuns: 0, flowCalls: 0, interleavings: 0, deletes: 0 };
const durations: Record<string, number> = {};
// Retry-later refusals readers met (busy transfer slots and the like), by status and body.
const retryRefusals: Record<string, number> = {};

before(async () => {
  stack = await startStack();
  app = await startApp(stack);
  owners = [];
  for (const label of ["stress-owner-a", "stress-owner-b", "stress-owner-c", "stress-owner-d"]) owners.push(await stack.signIn(label));
  moderator = await stack.signIn("stress-moderator", { moderator: true });
});
after(async () => {
  const report = { ...counts, retryRefusals, durations, totalMs: Date.now() - started };
  if (process.env.BEACHHERO_STRESS_REPORT) writeFileSync(process.env.BEACHHERO_STRESS_REPORT, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  console.log(`stress-report ${JSON.stringify(report)}`);
  await app?.stop();
  await stack?.stop();
});

/** Runs one test body and records how long it took. */
function timed(name: string, timeout: number, body: () => Promise<void>) {
  test(name, { timeout }, async () => {
    const at = Date.now();
    await body();
    durations[name.split(":")[0]] = Date.now() - at;
  });
}

// ---- requests, files, rows

async function get(pathname: string, as?: Actor) {
  counts.httpRequests += 1;
  return fetch(app.origin + pathname, { redirect: "manual", headers: as ? { cookie: as.cookie } : {} });
}
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
async function playback(id: string) {
  const response = await get(`/api/media/${id}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { status: response.status, sha: response.status === 200 ? sha(bytes) : null };
}

/** Uploads through PUT /api/upload/[id] after the draft row, as the upload page does. */
async function upload(owner: Actor, kind: Kind, caption: string) {
  const id = randomUUID();
  const bytes = kind === "photo" ? photoBytes : clipBytes;
  const contentType = kind === "photo" ? "image/jpeg" : "video/mp4";
  const made = await stack.db.account(owner.id).query(
    `insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path, caption)
     values ($1, $2, $3, $4, $5, $6, $7)`, [id, BEACH, DATE, kind, contentType, storagePathFor(owner.id, id, kind === "photo" ? "jpg" : "mp4"), caption]);
  assert.equal(made.error, null, made.error?.message);
  // One upload at a time per account and three server-wide: a busy server answers 429 and the upload
  // page tries again. Anything else than 204 or 429 fails the run.
  for (let attempt = 0; ; attempt++) {
    counts.httpRequests += 1;
    const put = await fetch(`${app.origin}/api/upload/${id}`, {
      method: "PUT", body: new Uint8Array(bytes),
      headers: { cookie: owner.cookie, origin: app.origin, "content-type": contentType, "content-length": String(bytes.length) },
    });
    await put.arrayBuffer();
    if (put.status === 204) break;
    assert.equal(put.status, 429, `upload refused (${put.status})`);
    assert.ok(attempt < 400, "the upload never got a slot");
    counts.busyRefusals += 1;
    await new Promise((resolve) => setTimeout(resolve, 25 + Math.floor(Math.random() * 50)));
  }
  counts.uploads += 1;
  return id;
}

/** The publication worker, as the Publish button runs it. The per-account hourly cap is lifted for the run. */
async function publish(owner: Actor, id: string) {
  for (let attempt = 0; attempt < 40; attempt++) {
    await stack.operator.query("delete from beachhero_private.publication_attempts where owner_id = $1", [owner.id]);
    const result = await prepareStoredMedia(stack.operatorAuthPool, owner.id, id, false, {
      store: stack.store, scoped: (account, scope) => stack.db.account(account, scope),
    });
    if (result === "published" || result === "already_published") {
      counts.publications += 1;
      return;
    }
    assert.equal(result, "temporary", `publication refused: ${result}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail("publication did not finish");
}
async function published(owner: Actor, kind: Kind, caption = `Synthetic stress ${kind}`) {
  const id = await upload(owner, kind, caption);
  await publish(owner, id);
  counts.items += 1;
  return id;
}

async function files(id: string) {
  const { rows } = await stack.operator.query<{ kind: ObjectKind; id: string }>(
    `select 'original' as kind, o.id::text from public.media m join storage.objects o on o.bucket_id = 'media' and o.name in (m.storage_path, m.quarantine_path)
      where m.id = $1
     union all select 'rendition', r.object_id::text from beachhero_private.media_renditions r where r.media_id = $1`, [id]);
  return rows;
}
const livePath = (kind: string, id: string) => join(stack.mediaRoot, kind === "original" ? "originals" : "renditions", id.slice(0, 2), id);
const quarantinePath = (kind: string, id: string) => join(stack.mediaRoot, "quarantine", kind, id);
const exists = (path: string) => existsSync(path);
async function where(id: string) {
  return (await files(id)).map(({ kind, id: object }) =>
    exists(livePath(kind, object)) ? (exists(quarantinePath(kind, object)) ? "both" : "live")
      : exists(quarantinePath(kind, object)) ? "quarantine" : "gone");
}
/** Every file name anywhere under the media root. */
function everyName(folder = stack.mediaRoot): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? everyName(join(folder, entry.name)) : [entry.name]);
}
async function status(id: string) {
  const { rows } = await stack.operator.query<{ status: string }>("select status from public.media where id = $1", [id]);
  return rows[0]?.status ?? "gone";
}
/** hide_media and unhide_media audit rows of one item, oldest first. */
async function auditTrail(id: string) {
  const { rows } = await stack.operator.query<{ action: string }>(
    "select action from public.moderation_actions where media_id = $1 and action in ('hide_media', 'unhide_media') order by id", [id]);
  return rows.map((row) => row.action);
}

/**
 * §5.2: published means every file live with the same public bytes; hidden means refused. The audit
 * trail alternates hide, unhide, hide... (a repeat or a lost race adds no row) and ends on the state.
 */
async function invariants(id: string, reference: string, label: string) {
  const state = await status(id);
  if (state === "published") {
    assert.deepEqual(await where(id), ["live", "live"], `${label}: published with a file out of the live tree`);
    assert.deepEqual(await playback(id), { status: 200, sha: reference }, `${label}: published bytes`);
  } else {
    assert.equal(state, "hidden", label);
    assert.equal((await playback(id)).status, 404, `${label}: hidden yet served`);
  }
  const trail = await auditTrail(id);
  trail.forEach((action, index) => assert.equal(action, index % 2 === 0 ? "hide_media" : "unhide_media", `${label}: audit ${trail.join(",")}`));
  assert.equal(trail.at(-1) === "hide_media", state === "hidden", `${label}: last audit row vs ${state}`);
  return state;
}

// ---- the operator tool, as a child process and in process

function cli(args: string[]) {
  counts.cliRuns += 1;
  return new Promise<{ status: number | null; json: Record<string, unknown> }>((resolve) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/moderate-media.mts", ...args, "--json"], {
      cwd: WEB,
      env: { PATH: process.env.PATH ?? "", TMPDIR: process.env.TMPDIR ?? "/tmp", BEACHHERO_OPERATOR_DB_URL: stack.postgres.adminUrl,
        BEACHHERO_MEDIA_ROOT: stack.mediaRoot, BEACHHERO_DEPLOYMENT: "local" },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => {
      const lines = stdout.split("\n").filter(Boolean);
      assert.equal(lines.length, 1, `one JSON object expected: ${stdout}${stderr}`);
      assert.ok(!stdout.includes(stack.postgres.adminUrl) && !stderr.includes(stack.postgres.adminUrl));
      resolve({ status: code, json: JSON.parse(lines[0]) });
    });
  });
}

/**
 * A pause point: the operation under test calls hit(name) before (and after) each database call and
 * file step. When the named point (optionally its nth hit, `name#n`) is reached the operation waits
 * there until release(). Every other point passes straight through.
 */
function pausePoint(target: string) {
  let arrive!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => { arrive = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const seen = new Map<string, number>();
  let fired = false;
  return {
    reached, release,
    async hit(name: string) {
      const n = (seen.get(name) ?? 0) + 1;
      seen.set(name, n);
      if (fired || (target !== name && target !== `${name}#${n}`)) return;
      fired = true;
      arrive();
      await gate;
    },
  };
}
type Hook = (name: string) => Promise<void>;
const passThrough: Hook = async () => undefined;

/** Pauses `first` at `point`, runs `second` to the end right there, then lets `first` finish. */
async function interleave<A, B>(point: string, first: (hook: Hook) => Promise<A>, second: () => Promise<B>): Promise<[A, B]> {
  counts.interleavings += 1;
  const pause = pausePoint(point);
  const running = first(pause.hit);
  const reachedFirst = await Promise.race([pause.reached.then(() => true), running.then(() => false)]);
  assert.ok(reachedFirst, `the operation finished without reaching ${point}`);
  const other = await second();
  pause.release();
  return [await running, other];
}

/** The real file store, reporting each file step to the hook. */
function hookedStore(hook: Hook) {
  const store = createObjectStore(stack.mediaRoot, { onStep: (step) => hook(`step:${step}`) });
  return {
    async quarantine(kind: ObjectKind, id: string) { await hook("store:quarantine"); return store.quarantine(kind, id); },
    async unquarantine(kind: ObjectKind, id: string) { await hook("store:unquarantine"); return store.unquarantine(kind, id); },
    async stat(kind: ObjectKind, id: string, options?: Parameters<typeof store.stat>[2]) { await hook("store:stat"); return store.stat(kind, id, options); },
    async remove(kind: ObjectKind, id: string) { await hook("store:remove"); return store.remove(kind, id); },
  };
}
/** An app actor's database calls, reported to the hook before and after each one. */
function hookedRpc(actor: Actor, hook: Hook) {
  const db = stack.db.account(actor.id);
  return async (fn: string, args: Record<string, unknown>) => {
    await hook(`rpc:${fn}`);
    const result = await db.rpc(fn, args);
    await hook(`after:${fn}`);
    return result;
  };
}
/** The moderator's Unhide (the /mod and /media buttons run this flow). */
function moderatorUnhide(id: string, hook: Hook = passThrough, reason?: string) {
  counts.flowCalls += 1;
  const client: UnhideClient = { rpc: hookedRpc(moderator, hook), store: hookedStore(hook) };
  return unhideMediaFlow(client, id, reason);
}
function moderatorHide(id: string, hook: Hook = passThrough) {
  counts.flowCalls += 1;
  const client: HideClient = { rpc: hookedRpc(moderator, hook), store: hookedStore(hook) };
  return hideMediaFlow(client, id, "Synthetic moderator hide");
}
function ownerDelete(owner: Actor, id: string, hook: Hook = passThrough) {
  counts.flowCalls += 1;
  counts.deletes += 1;
  const client: DeleteClient = { rpc: hookedRpc(owner, hook), store: hookedStore(hook) };
  return deleteMediaFlow(client, id);
}
/** The operator tool's own hide and unhide, in process, over the owner login, reported to the hook. */
function operatorDb(hook: Hook) {
  return {
    async query(sql: string, params?: unknown[]) {
      const name = /beachhero_private\.(\w+)/.exec(sql)?.[1] ?? "sql";
      await hook(`sql:${name}`);
      const result = await stack.operator.query(sql, params);
      await hook(`after:${name}`);
      return result;
    },
  } as unknown as Parameters<typeof operatorHide>[0];
}
function cliHideInProcess(id: string, hook: Hook = passThrough) {
  counts.flowCalls += 1;
  return operatorHide(operatorDb(hook), hookedStore(hook), "local", id, NOT_SURF, true);
}
function cliUnhideInProcess(id: string, hook: Hook = passThrough) {
  counts.flowCalls += 1;
  return operatorUnhide(operatorDb(hook), hookedStore(hook), "local", id, "Reviewed: false flag.");
}

// ---- the suite

const burst: { id: string; owner: Actor; kind: Kind }[] = [];

timed("burst: a burst of mixed photo and clip uploads all publish normally", 600_000, async () => {
  // 4 accounts x (3 photos + 2 clips), every upload request in flight at once. Five is the production
  // limit of open drafts per account, which this run keeps.
  const plan = owners.flatMap((owner) => [...Array(3).fill("photo"), ...Array(2).fill("clip")].map((kind: Kind, n) => ({ owner, kind, n })));
  const ids = await Promise.all(plan.map(({ owner, kind, n }) => upload(owner, kind, `Synthetic burst ${kind} ${n}`)));
  // The publication worker runs one item at a time project-wide; the accounts ask in parallel.
  await Promise.all(owners.map(async (owner) => {
    for (const [index, entry] of plan.entries()) if (entry.owner === owner) await publish(owner, ids[index]);
  }));
  plan.forEach((entry, index) => burst.push({ id: ids[index], owner: entry.owner, kind: entry.kind }));
  counts.items += burst.length;
  const gallery = await (await get(`/gallery?beach=${BEACH}&date=${DATE}`)).text();
  for (const { id } of burst) {
    assert.equal(await status(id), "published");
    assert.ok(gallery.includes(id), "every published item is in the gallery");
    assert.equal((await playback(id)).status, 200);
    assert.deepEqual(await where(id), ["live", "live"]);
  }
  // All of them are on the operator's review list.
  const listed = await cli(["list-published", "--limit", "1000"]);
  const listedIds = new Set((listed.json.items as { mediaId: string }[]).map((item) => item.mediaId));
  for (const { id } of burst) assert.ok(listedIds.has(id));
});

timed("readers: readers during repeated hide and unhide get the right bytes or a refusal, never a 500; after hide returns nothing new succeeds", 600_000, async () => {
  const items = [burst.find((entry) => entry.kind === "clip")!, burst.find((entry) => entry.kind === "photo")!];
  const references = new Map<string, string>();
  for (const { id } of items) references.set(id, (await playback(id)).sha!);
  const problems: string[] = [];
  // Per item: when the latest hide returned, and when the next unhide started (Infinity until then).
  const windows = new Map<string, { hiddenAt: number; unhideAt: number }[]>(items.map(({ id }) => [id, []]));
  let reading = true;
  const reader = async (id: string, path: string) => {
    while (reading) {
      const at = performance.now();
      counts.readerRequests += 1;
      let response: Response;
      try {
        response = await get(path.replace("ID", id));
      } catch (error) {
        problems.push(`${path}: ${String(error)}`);
        continue;
      }
      // The answer was decided by the time its headers arrived.
      const answeredAt = performance.now();
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (response.status === 200) {
        if (path.startsWith("/api/media/") && sha(bytes) !== references.get(id)) problems.push(`${path}: wrong bytes`);
        // Asked after a hide returned and answered before the next unhide began: that is a leak.
        if (windows.get(id)!.some((w) => at > w.hiddenAt && answeredAt < w.unhideAt)) problems.push(`${path}: served after hide returned`);
      } else if (response.status === 503) {
        // A "try again shortly" refusal is fine, if it says so and is never cached.
        const proper = response.headers.get("retry-after") && /no-store/.test(response.headers.get("cache-control") ?? "");
        if (!proper) problems.push(`${path}: 503 without Retry-After and no-store`);
        const key = `${path.split("/").slice(0, -1).join("/")} 503 ${new TextDecoder().decode(bytes).slice(0, 60)}`;
        retryRefusals[key] = (retryRefusals[key] ?? 0) + 1;
      } else if (response.status !== 404) {
        problems.push(`${path}: ${response.status}`);
      }
    }
  };
  const readers = items.flatMap(({ id, kind }) => [
    reader(id, "/api/media/ID"), reader(id, "/api/media/ID"), reader(id, "/api/media/ID"), reader(id, "/media/ID"),
    ...(kind === "clip" ? [reader(id, "/api/landing-clip/ID")] : []),
  ]);
  const ROUNDS = 6;
  try {
    for (let round = 0; round < ROUNDS; round++) {
      await Promise.all(items.map(async ({ id }) => {
        const hidden = await cli(["hide", "--id", id, "--override-unhide"]);
        assert.equal(hidden.json.result, "hidden", JSON.stringify(hidden.json));
        const window = { hiddenAt: performance.now(), unhideAt: Infinity };
        windows.get(id)!.push(window);
        // Brand-new requests right after the hide returned: every one refused.
        for (const path of ["/api/media/ID", "/media/ID", "/api/media/ID"]) {
          const response = await get(path.replace("ID", id));
          await response.arrayBuffer();
          assert.equal(response.status, 404, `round ${round}: ${path} after hide`);
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
        window.unhideAt = performance.now();
        const unhidden = round % 2 === 0 ? await moderatorUnhide(id) : (await cli(["unhide", "--id", id])).json;
        assert.equal((unhidden as { result?: string }).result, "unhidden", JSON.stringify(unhidden));
        await new Promise((resolve) => setTimeout(resolve, 150));
      }));
    }
  } finally {
    reading = false;
    await Promise.all(readers);
  }
  assert.deepEqual(problems, []);
  for (const { id } of items) {
    await invariants(id, references.get(id)!, "readers");
    assert.deepEqual(await auditTrail(id), Array.from({ length: ROUNDS * 2 }, (_, i) => (i % 2 === 0 ? "hide_media" : "unhide_media")));
  }
});

timed("parallel: repeated and parallel hide and unhide calls add one audit row per change; §5.2 holds", 600_000, async () => {
  const { id } = burst.find((entry) => entry.kind === "clip" && entry.owner === owners[1])!;
  const reference = (await playback(id)).sha!;
  let hides = 0;
  let unhides = 0;
  for (let round = 0; round < 3; round++) {
    // Six hides at once (three tool runs, two in process, one moderator): exactly one hides.
    const hidden = await Promise.all([
      cli(["hide", "--id", id, "--override-unhide"]).then((r) => r.json), cli(["hide", "--id", id, "--override-unhide"]).then((r) => r.json),
      cli(["hide", "--id", id, "--override-unhide"]).then((r) => r.json),
      cliHideInProcess(id).then((r) => r.body), cliHideInProcess(id).then((r) => r.body), moderatorHide(id),
    ]);
    const hideResults = hidden.map((r) => (r as { result?: string }).result).sort();
    assert.deepEqual(hideResults, ["already_hidden", "already_hidden", "already_hidden", "already_hidden", "already_hidden", "hidden"], JSON.stringify(hidden));
    hides += 1;
    assert.deepEqual(await where(id), ["quarantine", "quarantine"]);
    // Five unhides at once: exactly one unhides.
    const unhidden = await Promise.all([moderatorUnhide(id), moderatorUnhide(id), cliUnhideInProcess(id).then((r) => r.body),
      cli(["unhide", "--id", id]).then((r) => r.json), cli(["unhide", "--id", id]).then((r) => r.json)]);
    assert.deepEqual(unhidden.map((r) => (r as { result?: string }).result).sort(),
      ["already_visible", "already_visible", "already_visible", "already_visible", "unhidden"], JSON.stringify(unhidden));
    unhides += 1;
    await invariants(id, reference, `round ${round}`);
    // Repeats change nothing and add no rows.
    assert.equal((await cli(["unhide", "--id", id])).json.result, "already_visible");
    assert.deepEqual(await cli(["hide", "--id", id]).then((r) => r.json), { ok: false, code: "previously_unhidden" });
    const trail = await auditTrail(id);
    assert.deepEqual([trail.filter((a) => a === "hide_media").length, trail.filter((a) => a === "unhide_media").length], [hides, unhides]);
  }
  // Mixed hides and unhides fired together, no pauses: whatever wins, §5.2 holds, and one retry of the
  // winning side converges the files.
  for (let round = 0; round < 10; round++) {
    const results = await Promise.all([cliHideInProcess(id), moderatorUnhide(id), cliHideInProcess(id), cliUnhideInProcess(id), moderatorUnhide(id)]);
    // HERO-37: however the moves interleave, every file keeps a name, live or quarantined.
    assert.ok(!(await where(id)).includes("gone"), `mixed ${round}: a file has no name left ${JSON.stringify(results)}`);
    const state = await invariants(id, reference, `mixed ${round}`);
    if (state === "hidden") {
      assert.ok(["already_hidden", "hidden"].includes(String((await cliHideInProcess(id)).body.result)));
      assert.deepEqual(await where(id), ["quarantine", "quarantine"], `mixed ${round}`);
      assert.equal((await moderatorUnhide(id)).ok, true);
    } else {
      assert.deepEqual(await moderatorUnhide(id), { ok: true, result: "already_visible" });
    }
    await invariants(id, reference, `mixed ${round} after`);
    assert.equal(await status(id), "published");
  }
});

timed("interleavings: a hide and an unhide paused at each step of the other never leave a published item with a quarantined file", 600_000, async () => {
  const { id } = burst.find((entry) => entry.kind === "photo" && entry.owner === owners[2])!;
  const reference = (await playback(id)).sha!;
  const hidden = async () => {
    if (await status(id) === "published") assert.equal((await cliHideInProcess(id)).body.result, "hidden");
    assert.deepEqual(await where(id), ["quarantine", "quarantine"]);
  };
  const published = async () => {
    if (await status(id) === "hidden") {
      await cliHideInProcess(id); // finishes any move a lost race left over
      assert.equal((await moderatorUnhide(id)).ok, true);
    }
    assert.deepEqual(await moderatorUnhide(id), { ok: true, result: "already_visible" });
    assert.deepEqual(await where(id), ["live", "live"]);
  };
  /** One retry of whichever side holds the item converges its files. */
  async function converge(label: string) {
    const state = await invariants(id, reference, label);
    if (state === "hidden") {
      assert.equal((await cliHideInProcess(id)).body.result, "already_hidden", label);
      assert.deepEqual(await where(id), ["quarantine", "quarantine"], label);
    } else {
      assert.deepEqual(await moderatorUnhide(id), { ok: true, result: "already_visible" }, label);
      assert.deepEqual(await where(id), ["live", "live"], label);
    }
    await invariants(id, reference, `${label} (converged)`);
  }

  // An unhide paused at each of its steps while a hide (the tool's, with the override) runs to the end.
  const unhidePoints = ["rpc:unhide_media_files", "store:unquarantine#2", "step:unquarantine:checked", "step:unquarantine:moved",
    "rpc:finish_unhide_media",
    "after:finish_unhide_media", "store:stat#3"];
  for (const point of unhidePoints) {
    await hidden();
    await interleave(point, (hook) => moderatorUnhide(id, hook), () => cliHideInProcess(id));
    await converge(`unhide paused at ${point}, hide ran`);
    await published();
  }
  // HERO-37: three actors. The moderator's unhide pauses at each file step while a second unhide and then
  // a hide run to the end as real operator-tool processes. No file may lose its last name; which side
  // wins is not the point.
  for (const point of ["step:unquarantine:checked", "step:unquarantine:moved"]) {
    await hidden();
    const label = `unhide paused at ${point}, a tool unhide and a tool hide ran`;
    const [first, [second, hide]] = await interleave(point, (hook) => moderatorUnhide(id, hook),
      async () => [await cli(["unhide", "--id", id]), await cli(["hide", "--id", id, "--override-unhide"])] as const);
    assert.ok(!(await where(id)).includes("gone"), `${label}: ${JSON.stringify({ first, second: second.json, hide: hide.json })}`);
    await converge(label);
    await published();
  }
  // A hide paused at each of its steps while an unhide runs to the end. The first two points come
  // before the database flip (operator_hide_media), so the unhide finds the item published and the
  // hide then proceeds; the rest come after it.
  const hidePoints = ["sql:operator_hide_media", "after:operator_hide_media", "sql:operator_hidden_media_files", "store:quarantine#2",
    "sql:operator_finish_hidden_media_relocation", "sql:operator_unhide_media_check"];
  for (const point of hidePoints) {
    await published();
    if (point === "sql:operator_unhide_media_check") {
      // Only reached after the relocation finish was refused, so the unhide runs inside an outer pause.
      const outer = pausePoint("sql:operator_finish_hidden_media_relocation");
      const inner = pausePoint(point);
      counts.interleavings += 1;
      const running = cliHideInProcess(id, async (name) => { await outer.hit(name); await inner.hit(name); });
      await outer.reached;
      assert.equal((await moderatorUnhide(id)).ok, true);
      outer.release();
      await inner.reached;
      inner.release();
      assert.deepEqual((await running).body, { ok: false, code: "failed", detail: "unhidden_meanwhile" });
    } else {
      const [hideResult, unhideResult] = await interleave(point, (hook) => cliHideInProcess(id, hook), () => moderatorUnhide(id));
      if (point === "sql:operator_finish_hidden_media_relocation") {
        assert.deepEqual(hideResult.body, { ok: false, code: "failed", detail: "unhidden_meanwhile" }, "the lost hide is a plain failure");
        assert.deepEqual(unhideResult, { ok: true, result: "unhidden" });
      }
    }
    await converge(`hide paused at ${point}, unhide ran`);
  }
  // The moderator's Hide against the tool's unhide, both ways round.
  await hidden();
  await interleave("rpc:finish_unhide_media", (hook) => moderatorUnhide(id, hook), () => moderatorHide(id));
  await converge("moderator hide inside an unhide");
  await published();
  await interleave("rpc:finish_hidden_media_relocation", (hook) => moderatorHide(id, hook), () => cliUnhideInProcess(id));
  await converge("tool unhide inside a moderator hide");
  await published();
  // Found by the parallel test: an unhide repairing a published item sees it hidden again and hands the
  // files back to quarantine, while a third unhide publishes it right then. The repair must look again
  // and bring the files back live.
  {
    counts.interleavings += 1;
    const listing = pausePoint("rpc:unhide_media_files");
    const handingBack = pausePoint("store:quarantine");
    const repairing = moderatorUnhide(id, async (name) => { await listing.hit(name); await handingBack.hit(name); });
    await listing.reached;
    assert.equal((await cliHideInProcess(id)).body.result, "hidden");
    listing.release();
    await handingBack.reached;
    assert.deepEqual(await moderatorUnhide(id), { ok: true, result: "unhidden" });
    handingBack.release();
    assert.deepEqual(await repairing, { ok: true, result: "already_visible" });
    assert.equal(await status(id), "published");
    assert.deepEqual(await where(id), ["live", "live"], "a repair racing a third unhide");
    await converge("repair racing a third unhide");
  }
  await invariants(id, reference, "interleavings end");
});

timed("deletes: owner deletes while hidden and during an unhide leave nothing behind, and nothing comes back", 600_000, async () => {
  const owner = owners[0];
  const gone = async (id: string, objects: { kind: ObjectKind; id: string }[], label: string) => {
    assert.equal(await status(id), "gone", `${label}: row`);
    const names = new Set(everyName());
    for (const object of objects) assert.ok(!names.has(object.id), `${label}: ${object.kind} left on disk`);
    assert.equal((await playback(id)).status, 404, label);
    assert.equal((await get(`/media/${id}`)).status, 404, label);
  };
  const afterwards = async (id: string, objects: { kind: ObjectKind; id: string }[], label: string) => {
    // Nothing brings it back: an unhide, a tool unhide, a hide, the review list.
    assert.equal((await moderatorUnhide(id)).ok, false, label);
    assert.deepEqual((await cli(["unhide", "--id", id])).json, { ok: false, code: "not_found" }, label);
    assert.deepEqual((await cli(["hide", "--id", id])).json, { ok: false, code: "not_found" }, label);
    const listed = await cli(["list-published", "--limit", "1000"]);
    assert.ok(!(listed.json.items as { mediaId: string }[]).some((item) => item.mediaId === id), label);
    await gone(id, objects, `${label} (afterwards)`);
  };
  const hiddenItem = async (kind: Kind) => {
    const id = await published(owner, kind);
    assert.equal((await cli(["hide", "--id", id])).json.result, "hidden");
    return { id, objects: await files(id) };
  };

  // While hidden, no race.
  for (const kind of ["photo", "clip"] as const) {
    const { id, objects } = await hiddenItem(kind);
    assert.deepEqual(await ownerDelete(owner, id), { ok: true, result: "deleted" });
    await gone(id, objects, `hidden ${kind}`);
    await afterwards(id, objects, `hidden ${kind}`);
  }

  // An unhide that has passed its check, paused at each later step while the owner's delete runs to the end.
  for (const point of ["rpc:unhide_media_files", "store:unquarantine#2", "step:unquarantine:checked", "step:unquarantine:moved",
    "rpc:finish_unhide_media",
    "after:finish_unhide_media", "store:stat#3"]) {
    const { id, objects } = await hiddenItem(point.length % 2 === 0 ? "clip" : "photo");
    const [unhidden, deleted] = await interleave(point, (hook) => moderatorUnhide(id, hook), () => ownerDelete(owner, id));
    assert.deepEqual(deleted, { ok: true, result: "deleted" }, point);
    if (point === "after:finish_unhide_media" || point === "store:stat#3") {
      // The unhide's publish had committed before the delete; its last look reports what it saw.
      assert.ok(unhidden.ok || unhidden.code === "restore_pending", `${point}: ${JSON.stringify(unhidden)}`);
    } else {
      assert.equal(unhidden.ok, false, `${point}: ${JSON.stringify(unhidden)}`);
    }
    await gone(id, objects, `unhide paused at ${point}`);
    await afterwards(id, objects, `unhide paused at ${point}`);
  }

  // The reverse (Reviewer M1): the owner's delete paused inside its file removal while an unhide that had
  // already passed its check moves the files back live, then both finish.
  for (const point of ["step:remove:live", "step:remove:quarantine", "rpc:confirm_media_file_removed", "store:remove#2"]) {
    const { id, objects } = await hiddenItem("clip");
    // Paused just before its first move: it saw "ready" and listed the files before the delete began.
    const checked = pausePoint("store:unquarantine");
    counts.interleavings += 1;
    const unhide = moderatorUnhide(id, checked.hit);
    await checked.reached;
    const [deleted] = await interleave(point, (hook) => ownerDelete(owner, id, hook), async () => {
      checked.release();
      return unhide;
    });
    const unhidden = await unhide;
    assert.equal(unhidden.ok, false, `${point}: ${JSON.stringify(unhidden)}`);
    assert.equal((deleted as { ok: boolean }).ok, true, `${point}: ${JSON.stringify(deleted)}`);
    await gone(id, objects, `delete paused at ${point}`);
    await afterwards(id, objects, `delete paused at ${point}`);
  }
});

timed("expired: an unhide of an expired capture is refused by the tool and the moderator flow; it stays hidden", 300_000, async () => {
  // Not one the readers used: this one has never been hidden.
  const id = burst.filter((entry) => entry.kind === "photo" && entry.owner === owners[0])[1].id;
  assert.equal((await cli(["hide", "--id", id])).json.result, "hidden");
  await stack.operator.query("update public.media set published_at = now() - interval '31 days', expires_at = now() - interval '1 minute' where id = $1", [id]);
  const before = await auditTrail(id);
  const refusals = await Promise.all([cli(["unhide", "--id", id]).then((r) => r.json), moderatorUnhide(id), cliUnhideInProcess(id).then((r) => r.body)]);
  assert.deepEqual(refusals, [{ ok: false, code: "expired" }, { ok: false, stage: "check", code: "expired" }, { ok: false, code: "expired" }]);
  assert.equal(await status(id), "hidden");
  assert.deepEqual(await where(id), ["quarantine", "quarantine"]);
  assert.equal((await playback(id)).status, 404);
  assert.deepEqual(await auditTrail(id), before, "a refusal adds no audit row");
  assert.deepEqual(await auditTrail(id), ["hide_media"]);
});
