// Runs the real sweep script against a disposable Postgres container and real files.
// Needs Docker and the postgres:17 image. Run: node --experimental-strip-types --test scripts/media-sweep.integration.mts
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Pool } from "pg";
import { createObjectStore } from "../src/lib/storage/object-store.ts";

test("the sweep removes only old, unreferenced files and refuses an unreachable database", { timeout: 120_000 }, async (t) => {
  const password = randomBytes(12).toString("hex");
  const container = execFileSync("docker", ["run", "-d", "--rm", "-e", `POSTGRES_PASSWORD=${password}`, "-p", "127.0.0.1::5432", "postgres:17"], { encoding: "utf8" }).trim();
  const root = mkdtempSync(join(tmpdir(), "bh-sweep-"));
  t.after(() => { spawnSync("docker", ["rm", "-f", container]); rmSync(root, { recursive: true, force: true }); });
  const port = execFileSync("docker", ["port", container, "5432/tcp"], { encoding: "utf8" }).trim().split(":").pop();
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  const pool = new Pool({ connectionString: url });
  for (let attempt = 0; ; attempt++) {
    try { await pool.query("select 1"); break; } catch (error) { if (attempt > 60) throw error; await new Promise((r) => setTimeout(r, 500)); }
  }
  await pool.query("create schema storage; create table storage.objects (id uuid primary key, bucket_id text not null)");

  const store = createObjectStore(root);
  const bytes = () => new Response(new Uint8Array(100)).body!;
  const known = randomUUID();
  const orphan = randomUUID();
  const fresh = randomUUID();
  for (const id of [known, orphan, fresh]) await store.put("original", id, bytes(), { maxBytes: 1000 });
  await pool.query("insert into storage.objects (id, bucket_id) values ($1, 'media')", [known]);
  const old = new Date(Date.now() - 3 * 3_600_000);
  for (const id of [known, orphan]) utimesSync(join(root, "originals", id.slice(0, 2), id), old, old);
  const run = (extra: string[], database = url) => spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/media-sweep.mts", ...extra], {
    cwd: new URL("..", import.meta.url).pathname, encoding: "utf8",
    env: { PATH: process.env.PATH, BEACHHERO_MEDIA_ROOT: root, BEACHHERO_SWEEP_DB_URL: database },
  });
  const dry = run(["--older-than-minutes", "60"]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Would remove 1 /);
  assert.deepEqual(await store.stat("original", orphan), { size: 100 });
  assert.equal(run(["--older-than-minutes", "5"]).status, 1, "a window under ten minutes is refused");
  const dead = run(["--apply"], `postgresql://postgres:${password}@127.0.0.1:1/postgres`);
  assert.notEqual(dead.status, 0);
  assert.deepEqual(await store.stat("original", orphan), { size: 100 }, "an unreachable database deletes nothing");
  const real = run(["--apply", "--older-than-minutes", "60"]);
  assert.equal(real.status, 0, real.stderr);
  assert.match(real.stdout, /Removed 1 /);
  assert.equal(await store.stat("original", orphan), null);
  assert.deepEqual(await store.stat("original", known), { size: 100 });
  assert.deepEqual(await store.stat("original", fresh), { size: 100 });
  assert.ok(!existsSync(join(root, "originals", orphan.slice(0, 2), orphan)));
  await pool.end();
});
