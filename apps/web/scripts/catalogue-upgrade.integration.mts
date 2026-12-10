// Upgrade to the catalogue beaches (20261215000000_catalogue_beaches.sql) on a database that already has
// captures, Shakas and check-ins at the five beaches: everything there stays as it was, the 54 spots become
// beaches without duplicates, a spot takes drafts, retries and published clips but not check-ins, and running
// the file or the migrator again changes nothing. It also records what the previous release's own beach query
// returns once the rows exist, which is what reverting only the app shows (DEVELOPMENT.md, "Catalogue beaches").
// Later migrations then run as the full set does: 20261216000000 turns on check-ins at Playa Hermosa - Osa
// Peninsula only, and replaying the catalogue file afterwards leaves that alone; the full set then ends with
// 20261219000000, which turns them on at every other beach and keeps the check-ins already made.
// Disposable PostgreSQL and local files, synthetic accounts and media only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { migrate, migrationsDirectory } from "./db-migrate.mts";
import { startStack, type Stack } from "./lib/stack.mts";
import { SURF_SPOTS } from "../src/lib/maps/surf-spots.ts";

const MIGRATION = "20261215000000_catalogue_beaches.sql";
const HERMOSA_MIGRATION = "20261216000000_playa_hermosa_osa_check_in.sql";
const ALL_BEACHES_MIGRATION = "20261219000000_all_beaches_check_in.sql";
const HERMOSA = "playa-hermosa-osa-peninsula-r14207463";
const FIVE = ["dominical", "pavones", "santa-teresa", "tamarindo", "uvita"];
const NOSARA = "playa-nosara-w411846810";
const BURICA = "punta-burica-n7567875499";
const DATE = "2026-11-21";
const clipBytes = readFileSync(new URL("./fixtures/synthetic-clip.mp4", import.meta.url));
const prefix = join(mkdtempSync(join(tmpdir(), "bh-catalogue-upgrade-")), "migrations") + "/";

let stack: Stack | undefined;
after(async () => {
  await stack?.stop();
  rmSync(join(prefix, ".."), { recursive: true, force: true });
});

async function publishClip(owner: string, beach: string) {
  const s = stack as Stack;
  const id = randomUUID();
  const path = `${owner}/${id}.mp4`;
  await s.operator.query(
    `insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at)
     values ($1, $2, $3, $4, 'clip', 'video/mp4', $5, 'published', now())`, [id, owner, beach, DATE, path]);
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

const rows = async (sql: string, values: unknown[] = []) => (await (stack as Stack).operator.query(sql, values)).rows;

/** Everything a person could already see or own before the upgrade. */
async function snapshot() {
  const s = stack as Stack;
  const anon = s.client.anon();
  const weekly = await anon.rpc("landing_weekly_clips");
  const activity = await anon.rpc("beach_activity");
  const galleries = await Promise.all(FIVE.map((beach) => anon.rpc("public_gallery", { p_beach_id: beach, p_date: DATE, p_limit: 200 })));
  for (const result of [weekly, activity, ...galleries]) assert.ifError(result.error);
  return {
    beaches: await rows(`select id, name, created_at::text from public.beaches where id = any($1) order by id`, [FIVE]),
    media: await rows("select id, owner_id, beach_id, status, captured_on::text, published_at::text from public.media order by id"),
    shakas: await rows("select account_id, media_id, reacted_at::text from beachhero_private.shaka_reactions order by media_id, account_id"),
    checkIns: await rows("select account_id, beach_id, activity, hours, expires_at::text from beachhero_private.beach_check_ins order by account_id"),
    weekly: weekly.data,
    // Counts only: lifetime minutes grow with the clock between two reads.
    activity: (activity.data as { beach_id: string; surfing: number; filming: number }[])
      .map(({ beach_id, surfing, filming }) => ({ beach_id, surfing, filming })).sort((a, b) => a.beach_id.localeCompare(b.beach_id)),
    galleries: galleries.map(({ data }) => data),
  };
}

/** The previous release's beach list (src/lib/beaches.ts at 4e21d5b), as the guest role runs it. */
async function previousReleaseBeaches() {
  const { data, error } = await (stack as Stack).db.anon().query<{ id: string; name: string }>("select id, name from public.beaches order by name");
  assert.ifError(error);
  return data ?? [];
}

const schemaState = () => rows(`
  select 'beaches' as kind, id || ':' || name || ':' || check_in_enabled || ':' || created_at as value from public.beaches
  union all select 'function', p.oid::regprocedure::text || ':' || md5(pg_get_functiondef(p.oid)) || ':' || coalesce(array_to_string(p.proacl, ','), '')
    from pg_proc p where p.oid in ('public.beach_activity()'::regprocedure, 'beachhero_private.save_check_in(text, text, integer)'::regprocedure)
  union all select 'table-acl', coalesce(array_to_string(c.relacl, ','), '') from pg_class c where c.oid = 'public.beaches'::regclass
  union all select 'policy', polname || ':' || pg_get_expr(polqual, polrelid) from pg_policy where polrelid = 'public.beaches'::regclass
  order by 1, 2`);

test("the catalogue migration upgrades a database with captures and check-ins without changing them", { timeout: 120_000 }, async () => {
  mkdirSync(prefix);
  const migrations = readdirSync(migrationsDirectory).filter((name) => /^\d{14}_.*\.sql$/.test(name)).sort();
  const previous = migrations.filter((name) => name < MIGRATION);
  // HERO-33's moderation migration and the HERO-34 capture activity migration came later and do not touch
  // beaches; HERO-35's turns on check-ins at every beach. They are left out of the copied set and applied last, on
  // top of the upgraded data, at the end of this test.
  assert.deepEqual(migrations.filter((name) => name > MIGRATION), [HERMOSA_MIGRATION, "20261217000000_automated_moderation_hide_unhide.sql",
    "20261218000000_profile_capture_activity.sql", ALL_BEACHES_MIGRATION],
    "only the Hermosa check-in, HERO-33 moderation, HERO-34 capture activity and HERO-35 all-beaches check-in migrations follow");
  for (const file of previous) copyFileSync(join(migrationsDirectory, file), join(prefix, file));
  stack = await startStack({ authSchema: false, migrations: prefix });
  const s = stack;

  const owner = await s.createAccount("catalogue-owner");
  const guest = await s.createAccount("catalogue-guest");
  const ownerClient = s.client.account(owner.id);
  const guestClient = s.client.account(guest.id);
  const pavones = await publishClip(owner.id, "pavones");
  const dominical = await publishClip(owner.id, "dominical");
  for (const id of [pavones, dominical]) assert.ifError((await guestClient.rpc("set_capture_shaka", { p_media_id: id, p_active: true })).error);
  assert.ifError((await guestClient.rpc("check_in_to_beach", { p_beach_id: "pavones", p_activity: "surfing", p_hours: 2 })).error);
  assert.ifError((await ownerClient.rpc("check_in_to_beach", { p_beach_id: "dominical", p_activity: "filming" })).error);
  // Before the upgrade a spot id is no beach: a draft there is refused by the foreign key.
  const early = randomUUID();
  assert.equal((await s.db.account(owner.id).query(
    "insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path) values ($1, $2, $3, 'clip', 'video/mp4', $4)",
    [early, NOSARA, DATE, `${owner.id}/${early}.mp4`])).error?.code, "23503");

  const before = await snapshot();
  assert.equal(before.media.length, 2);
  assert.equal(before.checkIns.length, 2);
  assert.deepEqual((await previousReleaseBeaches()).map(({ id }) => id).sort(), FIVE);

  copyFileSync(join(migrationsDirectory, MIGRATION), join(prefix, MIGRATION));
  assert.deepEqual(await migrate(s.postgres.adminUrl, { directory: prefix }), [MIGRATION.slice(0, 14)]);

  assert.deepEqual(await snapshot(), before, "captures, Shakas, check-ins, galleries, rankings and totals are unchanged");
  const all = await rows("select id, name, check_in_enabled from public.beaches order by id");
  assert.equal(all.length, 59);
  assert.equal(new Set(all.map(({ name }) => name.toLocaleLowerCase("en"))).size, 59, "no duplicate names");
  assert.deepEqual(all.filter(({ check_in_enabled }) => check_in_enabled).map(({ id }) => id), FIVE);
  assert.deepEqual(all.map(({ id }) => id).filter((id) => !FIVE.includes(id)).sort(), SURF_SPOTS.map(({ id }) => id).sort());
  assert.equal(all.find(({ id }) => id === BURICA)?.name, "Punta Burica");
  // Reverting only the app: the previous release's own query now lists all 59 (see DEVELOPMENT.md).
  assert.equal((await previousReleaseBeaches()).length, 59);

  // A spot takes check-ins from nobody, and a refused one leaves the existing check-in alone.
  for (const args of [{ p_beach_id: NOSARA, p_activity: "surfing" }, { p_beach_id: BURICA, p_activity: "filming", p_hours: 2 }]) {
    assert.equal((await guestClient.rpc("check_in_to_beach", args)).error?.code, "22023");
  }
  assert.deepEqual((await snapshot()).checkIns, before.checkIns);

  // A draft at a spot, a corrected beach on Try again, and a beach that is not on the list.
  const draft = randomUUID();
  assert.ifError((await s.db.account(owner.id).query(
    "insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path) values ($1, $2, $3, 'clip', 'video/mp4', $4)",
    [draft, NOSARA, DATE, `${owner.id}/${draft}.mp4`])).error);
  const retry = (beach: string) => ownerClient.rpc("update_own_draft_details", { p_media_id: draft, p_beach_id: beach, p_captured_on: DATE, p_caption: null });
  assert.deepEqual(await retry(BURICA).then(({ data, error }) => ({ data, error: error?.code })), { data: "updated", error: undefined });
  // The upload action answers this code with "Choose a beach from the list" (src/app/actions/media.ts).
  assert.equal((await retry("caldera-jetty")).error?.code, "23503");
  assert.equal((await rows("select beach_id from public.media where id = $1", [draft]))[0].beach_id, BURICA);

  // A published clip at a spot is in that beach's guest gallery and this week's ranking.
  const spotClip = await publishClip(owner.id, BURICA);
  assert.ifError((await guestClient.rpc("set_capture_shaka", { p_media_id: spotClip, p_active: true })).error);
  const anon = s.client.anon();
  const gallery = await anon.rpc("public_gallery", { p_beach_id: BURICA, p_date: DATE, p_limit: 200 });
  assert.ifError(gallery.error);
  assert.deepEqual((gallery.data as { id: string }[]).map(({ id }) => id), [spotClip]);
  const weekly = (await anon.rpc("landing_weekly_clips")).data as { beach_id: string; media_id: string }[];
  assert.equal(weekly.find(({ beach_id }) => beach_id === BURICA)?.media_id, spotClip);
  assert.equal(weekly.find(({ beach_id }) => beach_id === "pavones")?.media_id, pavones);

  // 20261216000000: Playa Hermosa - Osa Peninsula takes check-ins; nothing else changes, and the old check-ins stay.
  const media = await rows("select id, beach_id, status from public.media order by id");
  assert.equal((await guestClient.rpc("check_in_to_beach", { p_beach_id: HERMOSA, p_activity: "surfing" })).error?.code, "22023");
  copyFileSync(join(migrationsDirectory, HERMOSA_MIGRATION), join(prefix, HERMOSA_MIGRATION));
  assert.deepEqual(await migrate(s.postgres.adminUrl, { directory: prefix }), [HERMOSA_MIGRATION.slice(0, 14)]);
  const upgraded = await rows("select id, name, check_in_enabled from public.beaches order by id");
  assert.equal(upgraded.length, 59);
  assert.deepEqual(upgraded.filter(({ check_in_enabled }) => check_in_enabled).map(({ id }) => id), [...FIVE, HERMOSA].sort());
  assert.deepEqual(upgraded.map(({ id, name }) => ({ id, name })), all.map(({ id, name }) => ({ id, name })), "ids and names unchanged");
  assert.deepEqual(await rows("select id, beach_id, status from public.media order by id"), media);
  assert.deepEqual((await snapshot()).checkIns, before.checkIns);
  assert.ifError((await ownerClient.rpc("check_in_to_beach", { p_beach_id: HERMOSA, p_activity: "filming", p_hours: 2 })).error);
  const totals = (await anon.rpc("beach_activity")).data as { beach_id: string; surfing: number; filming: number }[];
  assert.deepEqual(totals.map(({ beach_id }) => beach_id).sort(), [...FIVE, HERMOSA].sort());
  assert.deepEqual(totals.filter(({ beach_id }) => beach_id === HERMOSA).map(({ surfing, filming }) => [surfing, filming]), [[0, 1]]);
  assert.equal((await guestClient.rpc("check_in_to_beach", { p_beach_id: NOSARA, p_activity: "surfing" })).error?.code, "22023");

  // Replay: either file again changes nothing, and the migrator has nothing left to apply.
  const state = await schemaState();
  const admin = new URL(s.postgres.adminUrl);
  for (const file of [MIGRATION, HERMOSA_MIGRATION]) {
    const replay = spawnSync("psql", ["--no-psqlrc", "--no-password", "--quiet", "--set=ON_ERROR_STOP=1", "--single-transaction", "--file", join(migrationsDirectory, file)], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, PGHOST: admin.hostname, PGPORT: admin.port, PGDATABASE: admin.pathname.slice(1),
        PGUSER: decodeURIComponent(admin.username), PGPASSWORD: decodeURIComponent(admin.password) },
    });
    assert.equal(replay.status, 0, replay.stderr);
    assert.deepEqual(await schemaState(), state, file);
  }
  assert.deepEqual(await migrate(s.postgres.adminUrl, { directory: prefix }), []);
  // Only the later HERO-33 moderation, HERO-34 capture activity and HERO-35 all-beaches check-in migrations are left
  // in the full set; they apply on top of this data.
  const checkIns = (await snapshot()).checkIns;
  const mediaBefore = await rows("select id, beach_id, status from public.media order by id");
  assert.deepEqual(await migrate(s.postgres.adminUrl), ["20261217000000", "20261218000000", ALL_BEACHES_MIGRATION.slice(0, 14)]);
  assert.deepEqual(await migrate(s.postgres.adminUrl), [], "the full migration set is applied, with unchanged checksums");
  assert.equal((await rows("select count(*)::int as n from public.media where beach_id = $1 and status = 'published'", [BURICA]))[0].n, 1);

  // 20261219000000: every beach takes check-ins; ids, names, captures and the check-ins already made stay.
  const everyBeach = await rows("select id, name, check_in_enabled from public.beaches order by id");
  assert.equal(everyBeach.length, 59);
  assert.equal(everyBeach.filter(({ check_in_enabled }) => check_in_enabled).length, 59);
  assert.deepEqual(everyBeach.map(({ id, name }) => ({ id, name })), all.map(({ id, name }) => ({ id, name })), "ids and names unchanged");
  assert.deepEqual(await rows("select id, beach_id, status from public.media order by id"), mediaBefore);
  assert.deepEqual((await snapshot()).checkIns, checkIns, "the existing check-ins are kept");
  const allTotals = (await anon.rpc("beach_activity")).data as { beach_id: string; surfing: number; filming: number }[];
  assert.equal(allTotals.length, 59);
  assert.deepEqual(allTotals.map(({ beach_id }) => beach_id).sort(), everyBeach.map(({ id }) => id).sort());
  assert.deepEqual(allTotals.filter(({ beach_id }) => beach_id === HERMOSA).map(({ surfing, filming }) => [surfing, filming]), [[0, 1]]);
  assert.ifError((await guestClient.rpc("check_in_to_beach", { p_beach_id: NOSARA, p_activity: "surfing", p_hours: 2 })).error);
  const spotTotals = (await anon.rpc("beach_activity")).data as { beach_id: string; surfing: number; filming: number }[];
  assert.deepEqual(spotTotals.filter(({ beach_id }) => beach_id === NOSARA).map(({ surfing, filming }) => [surfing, filming]), [[1, 0]]);
  assert.equal((await guestClient.rpc("check_in_to_beach", { p_beach_id: "caldera-jetty", p_activity: "surfing" })).error?.code, "22023");
  // Replaying it changes nothing.
  const finalState = await schemaState();
  const replay = spawnSync("psql", ["--no-psqlrc", "--no-password", "--quiet", "--set=ON_ERROR_STOP=1", "--single-transaction", "--file", join(migrationsDirectory, ALL_BEACHES_MIGRATION)], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, PGHOST: admin.hostname, PGPORT: admin.port, PGDATABASE: admin.pathname.slice(1),
      PGUSER: decodeURIComponent(admin.username), PGPASSWORD: decodeURIComponent(admin.password) },
  });
  assert.equal(replay.status, 0, replay.stderr);
  assert.deepEqual(await schemaState(), finalState, ALL_BEACHES_MIGRATION);
  assert.deepEqual(await migrate(s.postgres.adminUrl), []);
});
