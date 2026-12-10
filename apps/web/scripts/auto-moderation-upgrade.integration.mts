// HERO-33 upgrade: the database starts at the previous schema (every migration except HERO-33's)
// with captures a moderator already hid there: one whose files were moved to quarantine and one
// whose move never ran. After the HERO-33 migration, both unhide (operator tool and moderator flow),
// the owner sees the reason, and every query the previous build runs still works on the new schema.
// Disposable PostgreSQL and local files, synthetic accounts and media only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { migrate, migrationsDirectory } from "./db-migrate.mts";
import { hideMediaFlow } from "../src/lib/media/hide.ts";
import { unhideMediaFlow } from "../src/lib/media/unhide.ts";
import { startStack, type Stack } from "./lib/stack.mts";

const WEB = new URL("..", import.meta.url).pathname;
const clipBytes = readFileSync(new URL("./fixtures/synthetic-clip.mp4", import.meta.url));
const RELEASE = "20261217000000_automated_moderation_hide_unhide.sql";
const prefix = join(mkdtempSync(join(tmpdir(), "bh-automod-upgrade-")), "migrations") + "/";

let stack: Stack | undefined;
after(async () => {
  await stack?.stop();
  rmSync(join(prefix, ".."), { recursive: true, force: true });
});

async function publishClip(s: Stack, owner: string) {
  const id = randomUUID();
  const path = `${owner}/${id}.mp4`;
  await s.operator.query(
    `insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at, caption)
     values ($1, $2, 'pavones', '2026-11-21', 'clip', 'video/mp4', $3, 'published', now(), 'Synthetic upgrade clip')`, [id, owner, path]);
  const admin = s.client.admin();
  assert.ifError((await admin.storage.from("media").upload(path, clipBytes, { contentType: "video/mp4" })).error);
  const rendition = `${owner}/rendition-${randomUUID()}.mp4`;
  assert.ifError((await admin.storage.from("media").upload(rendition, clipBytes, { contentType: "video/mp4" })).error);
  await s.operator.query(
    `insert into beachhero_private.media_renditions (media_id, storage_path, content_type, object_id, revision, byte_size)
     select $1::uuid, o.name, o.metadata->>'mimetype', o.id, o.version, (o.metadata->>'size')::bigint
     from storage.objects o where o.bucket_id = 'media' and o.name = $2`, [id, rendition]);
  return id;
}

async function placement(s: Stack, id: string) {
  const { rows } = await s.operator.query<{ kind: string; id: string }>(
    `select 'original' as kind, o.id::text from public.media m join storage.objects o on o.bucket_id = 'media' and o.name in (m.storage_path, m.quarantine_path)
      where m.id = $1
     union all select 'rendition', r.object_id::text from beachhero_private.media_renditions r where r.media_id = $1`, [id]);
  return rows.map(({ kind, id: object }) => {
    const live = existsSync(join(s.mediaRoot, kind === "original" ? "originals" : "renditions", object.slice(0, 2), object));
    const quarantined = existsSync(join(s.mediaRoot, "quarantine", kind, object));
    return live && !quarantined ? "live" : quarantined && !live ? "quarantine" : live ? "both" : "gone";
  });
}

/** Every query the previous build's /me, /mod and /media/[id] pages run, as those pages run them. */
async function previousBuildQueries(s: Stack, owner: string, moderator: string, ids: string[]) {
  const mine = s.db.account(owner);
  const own = await mine.rpc("own_media", { p_limit: 200 });
  assert.equal(own.error, null, own.error?.message);
  assert.ok(ids.every((id) => (own.data as { id: string }[]).some((item) => item.id === id)));
  assert.equal((await mine.rpc("my_ready_media_renditions")).error, null);
  for (const id of ids) {
    for (const fn of ["media_delivery_target", "media_viewer_state", "capture_shakas"]) {
      assert.equal((await mine.rpc(fn, { p_media_id: id })).error, null, fn);
    }
  }
  const mod = s.db.account(moderator);
  const reports = await mod.query(
    `select r.id, r.media_id, r.reason, r.details, r.created_at,
            case when m.id is null then null
                 else jsonb_build_object('status', m.status, 'kind', m.kind, 'caption', m.caption) end as media
       from public.reports r left join public.media m on m.id = r.media_id
      where r.status = 'open' order by r.created_at asc limit 100`);
  assert.equal(reports.error, null);
  const log = await mod.query<{ action: string }>("select id, media_id, action, reason, created_at from public.moderation_actions order by created_at desc limit 20");
  assert.equal(log.error, null);
  const pending = await mod.rpc("pending_hidden_media", { p_before_hidden_at: null, p_before_id: null, p_limit: 51 });
  assert.equal(pending.error, null);
  return { log: (log.data as { action: string }[]).map((row) => row.action), pending: (pending.data as { id: string }[]).map((row) => row.id) };
}

test("captures hidden on the previous schema unhide after the HERO-33 migration; the previous build's queries still work", { timeout: 240_000 }, async () => {
  mkdirSync(prefix);
  // Every migration dated before HERO-33's; the later 20261218000000 grants on HERO-33's functions and
  // is applied together with it below, as the deploy does.
  const previous = readdirSync(migrationsDirectory).filter((name) => /^\d{14}_.*\.sql$/.test(name) && name < RELEASE).sort();
  assert.ok(readdirSync(migrationsDirectory).includes(RELEASE));
  for (const file of previous) copyFileSync(join(migrationsDirectory, file), join(prefix, file));
  stack = await startStack({ authSchema: false, migrations: prefix });
  const s = stack;
  const exists = async (fn: string) => (await s.operator.query<{ ok: boolean }>(
    "select exists (select 1 from pg_proc where proname = $1) as ok", [fn])).rows[0].ok;
  assert.equal(await exists("unhide_media_check"), false, "starts on the previous schema");

  const owner = (await s.createAccount("upgrade-owner")).id;
  const reporter = (await s.createAccount("upgrade-reporter")).id;
  const moderator = (await s.createAccount("upgrade-moderator", { moderator: true })).id;
  const flows = { rpc: (fn: string, args: Record<string, unknown>) => s.db.account(moderator).rpc(fn, args), store: s.store };

  // Hidden by a moderator on the previous schema, files moved.
  const moved = await publishClip(s, owner);
  await s.operator.query("insert into public.reports (media_id, reporter_id, reason) values ($1, $2, 'not_surf')", [moved, reporter]);
  assert.deepEqual(await hideMediaFlow(flows, moved, "Synthetic hide before the upgrade"), { ok: true, result: "hidden" });
  assert.deepEqual(await placement(s, moved), ["quarantine", "quarantine"]);
  // Hidden on the previous schema, but the file move never ran (an interrupted hide).
  const unmoved = await publishClip(s, owner);
  assert.equal((await s.db.account(moderator).rpc("hide_media", { p_media_id: unmoved, p_reason: "Synthetic unfinished hide" })).data, "hidden");
  assert.deepEqual(await placement(s, unmoved), ["live", "live"]);
  const dates = (await s.operator.query("select id, published_at, expires_at from public.media where id = any($1::uuid[]) order by id", [[moved, unmoved]])).rows;
  const before = await previousBuildQueries(s, owner, moderator, [moved, unmoved]);
  assert.ok(before.pending.includes(unmoved));

  // The HERO-33 migration and the later capture activity / operator role and all-beaches check-in migrations, as the deploy applies them.
  assert.deepEqual(await migrate(s.postgres.adminUrl), [RELEASE.slice(0, 14), "20261218000000", "20261219000000"]);
  assert.equal(await exists("unhide_media_check"), true);
  const applied = await s.operator.query<{ count: number }>("select count(*)::int as count from beachhero_migrations.applied");
  assert.equal(applied.rows[0].count, previous.length + 3);
  const role = await s.operator.query<{ ok: boolean }>(
    "select exists (select 1 from pg_roles where rolname = 'beachhero_operator_moderator' and not rolcanlogin and not rolbypassrls) as ok");
  assert.equal(role.rows[0].ok, true, "the NOLOGIN operator moderator role exists");
  // Re-running the migration is a no-op.
  await migrate(s.postgres.adminUrl);

  // The previous build keeps working on the new schema (it is still running until the new one starts).
  const during = await previousBuildQueries(s, owner, moderator, [moved, unmoved]);
  assert.deepEqual(during.pending, before.pending);

  // The owner now sees why; the moderator sees both in Recently hidden.
  const own = await s.db.account(owner).rpc("own_media", { p_limit: 200 });
  const reasons = Object.fromEntries((own.data as { id: string; hidden_reason: string | null }[]).map((item) => [item.id, item.hidden_reason]));
  assert.deepEqual([reasons[moved], reasons[unmoved]], ["Synthetic hide before the upgrade", "Synthetic unfinished hide"]);
  const recent = await s.db.account(moderator).rpc("recent_hidden_media", {});
  assert.equal(recent.error, null);
  const recentIds = (recent.data as { id: string }[]).map((item) => item.id);
  assert.ok(recentIds.includes(moved) && recentIds.includes(unmoved));

  // The operator tool unhides the moved one; the moderator flow the unfinished one.
  const run = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/moderate-media.mts", "unhide", "--id", moved, "--json"], {
    cwd: WEB, encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", TMPDIR: process.env.TMPDIR ?? "/tmp", BEACHHERO_OPERATOR_DB_URL: s.postgres.adminUrl,
      BEACHHERO_MEDIA_ROOT: s.mediaRoot, BEACHHERO_DEPLOYMENT: "local" },
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), { ok: true, result: "unhidden", mediaId: moved, environment: "local" });
  assert.deepEqual(await unhideMediaFlow(flows, unmoved), { ok: true, result: "unhidden" });
  for (const id of [moved, unmoved]) assert.deepEqual(await placement(s, id), ["live", "live"]);
  const after = (await s.operator.query("select id, published_at, expires_at from public.media where id = any($1::uuid[]) and status = 'published' order by id", [[moved, unmoved]])).rows;
  assert.deepEqual(after, dates, "published_at and expires_at unchanged");
  const ready = await s.db.reader().rpc("published_media_rendition", { p_media_id: moved });
  assert.equal(ready.error, null, ready.error?.message);
  assert.equal((ready.data as unknown[]).length, 1, "public playback has its copy again");

  // The previous build's moderation log still reads the new unhide rows (its page shows them as unknown).
  const final = await previousBuildQueries(s, owner, moderator, [moved, unmoved]);
  assert.equal(final.log.filter((action) => action === "unhide_media").length, 2);
  assert.ok(!final.pending.includes(unmoved));
  // Both were unhidden by a person, so the operator's review list leaves them out.
  const { rows } = await s.operator.query<{ media_id: string }>("select media_id from beachhero_private.operator_published_media(1000)");
  assert.ok(!rows.some((row) => row.media_id === moved || row.media_id === unmoved));
});
