// Upgrade to the profile release one migration at a time, in the live order (every other migration,
// including later-dated ones, first), with the previous release's expiry job
// running between the migration commits (the window the deploy closes by stopping the expiry timer,
// tested here as if that stop had been missed). A clip its owner deleted must never enter the lifetime
// Shaka totals, even when it was also due to expire; a clip the expiry job itself removed must.
// Disposable PostgreSQL and local files, synthetic accounts and media only.
// PROFILE_UPGRADE_MIGRATIONS (a directory, trailing slash) can point the three release files at
// another copy, to show the check failing on an earlier candidate; it defaults to db/migrations.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { migrate, migrationsDirectory } from "./db-migrate.mts";
import { startStack, type Stack } from "./lib/stack.mts";

const WEB = new URL("..", import.meta.url).pathname;
const clipBytes = readFileSync(new URL("./fixtures/synthetic-clip.mp4", import.meta.url));
const release = ["20261212100000_profile_activity.sql", "20261212110000_profile_pins.sql", "20261212120000_profile_release_fixes.sql"];
const source = process.env.PROFILE_UPGRADE_MIGRATIONS ?? migrationsDirectory;
const prefix = join(mkdtempSync(join(tmpdir(), "bh-profile-upgrade-")), "migrations") + "/";

let stack: Stack | undefined;
after(async () => {
  await stack?.stop();
  rmSync(join(prefix, ".."), { recursive: true, force: true });
});

async function publishClip(owner: string) {
  const s = stack as Stack;
  const id = randomUUID();
  const path = `${owner}/${id}.mp4`;
  await s.operator.query(
    `insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at)
     values ($1, $2, 'pavones', '2026-11-21', 'clip', 'video/mp4', $3, 'published', now())`, [id, owner, path]);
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

test("an owner-deleted due clip stays out of lifetime Shakas when the old expiry job runs mid-upgrade", async () => {
  mkdirSync(prefix);
  // Every migration except the release's, also those dated after it (HERO-19's draft retry details
  // went live first): the live order, where the release files are applied last. Migrations from
  // 20261217000000 on came after this release and build on it (20261218000000 replaces its 8-argument
  // public_profile), so they are applied after the release files, as a later deploy does.
  const all = readdirSync(migrationsDirectory).filter((name) => /^\d{14}_.*\.sql$/.test(name)).sort();
  const live = all.filter((name) => !release.includes(name) && name < "20261217000000_");
  const later = all.filter((name) => name >= "20261217000000_");
  for (const file of live) copyFileSync(join(migrationsDirectory, file), join(prefix, file));
  stack = await startStack({ authSchema: false, migrations: prefix });
  const applied = await stack.operator.query<{ version: string; count: number }>(
    "select max(version) as version, count(*)::int as count from beachhero_migrations.applied");
  assert.deepEqual(applied.rows[0], { version: live.at(-1)!.slice(0, 14), count: live.length },
    "the database starts at the live schema, every migration but the release's");
  assert.ok(live.some((name) => name.startsWith("20261213000000_")), "a migration dated after the release is already applied");

  const deleter = await stack.createAccount("upgrade-owner-deleted");
  const keeper = await stack.createAccount("upgrade-expired");
  const guest = await stack.createAccount("upgrade-guest");
  const ownerDeleted = await publishClip(deleter.id);
  const expired = await publishClip(keeper.id);
  for (const id of [ownerDeleted, expired]) {
    const shaka = await stack.client.account(guest.id).rpc("set_capture_shaka", { p_media_id: id, p_active: true });
    assert.ifError(shaka.error);
  }
  // The owner deletes one clip under the previous release (its delete flow has not finished), then
  // both clips pass their expiry time.
  assert.ifError((await stack.client.account(deleter.id).rpc("begin_media_deletion", { p_media_id: ownerDeleted })).error);
  await stack.operator.query(
    "update public.media set published_at = now() - interval '31 days', expires_at = now() - interval '1 minute' where id = any($1::uuid[])",
    [[ownerDeleted, expired]]);
  const state = await stack.operator.query("select id, deleting_at is not null as deleting from public.media where id = any($1::uuid[]) order by deleting",
    [[ownerDeleted, expired]]);
  assert.deepEqual(state.rows, [{ id: expired, deleting: false }, { id: ownerDeleted, deleting: true }]);

  for (const file of release) {
    copyFileSync(join(source, file), join(prefix, file));
    assert.deepEqual(await migrate(stack.postgres.adminUrl, { directory: prefix }), [file.slice(0, 14)]);
    if (file !== release[0]) continue;
    // The expiry job between the first and second migration commits. Its command line is the same
    // as the previous release's apart from one added log line; the database functions it calls are
    // the ones the migration just installed.
    const job = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/media-expiry.mts", "--apply"], {
      cwd: WEB, encoding: "utf8",
      env: { PATH: process.env.PATH, BEACHHERO_MEDIA_EXPIRY: "apply", BEACHHERO_SWEEP_DB_URL: stack.sweepUrl, BEACHHERO_MEDIA_ROOT: stack.mediaRoot },
    });
    assert.equal(job.status, 0, job.stderr + job.stdout);
    assert.match(job.stdout, /Expired 2 item\(s\)/);
    const left = await stack.operator.query("select id from public.media where id = any($1::uuid[])", [[ownerDeleted, expired]]);
    assert.equal(left.rowCount, 0, "both clips are gone after the expiry run");
  }
  // The later releases (automated moderation, capture activity) on top.
  for (const file of later) copyFileSync(join(migrationsDirectory, file), join(prefix, file));
  assert.deepEqual(await migrate(stack.postgres.adminUrl, { directory: prefix }), later.map((name) => name.slice(0, 14)),
    "the later migrations apply on top of the release");
  assert.deepEqual(await migrate(stack.postgres.adminUrl, source === migrationsDirectory ? {} : { directory: prefix }), [],
    "the full migration set is already applied, with unchanged checksums");

  const archive = async (account: string) => (await stack!.operator.query<{ shakas: number }>(
    "select coalesce((select shakas from beachhero_private.profile_shaka_archive where account_id = $1), 0)::int as shakas", [account])).rows[0].shakas;
  assert.equal(await archive(deleter.id), 0, "the owner-deleted clip's Shaka was not archived");
  assert.equal(await archive(keeper.id), 1, "the expired clip's Shaka was archived");
});
