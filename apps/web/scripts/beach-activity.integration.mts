// HERO-5 check-ins on a disposable plain PostgreSQL. Synthetic accounts only.
// Settings are changed only inside rolled-back transactions; totals are compared with what was there before.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import pg from "pg";
import { migrate, migrationsDirectory } from "./db-migrate.mts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { startPostgres } from "./lib/pg-fixture.mts";
import { startStack, type Stack } from "./lib/stack.mts";
import { SURF_SPOTS } from "../src/lib/maps/surf-spots.ts";

const HERMOSA = "playa-hermosa-osa-peninsula-r14207463";
const NOSARA = "playa-nosara-w411846810";
const BURICA = "punta-burica-n7567875499";
/** The beaches that take check-ins once every migration has run: all 59 (20261219000000_all_beaches_check_in.sql). */
const CHECK_IN_BEACHES = ["dominical", "pavones", "santa-teresa", "tamarindo", "uvita", ...SURF_SPOTS.map(({ id }) => id)].sort();

let stack: Stack;
let sql: Stack["sql"];
type Client = ReturnType<Stack["client"]["anon"]>;
let guest: Client;
let admin: Client;

type Actor = { id: string; client: Client };
const created: string[] = [];

async function actor(): Promise<Actor> {
  const account = await stack.createAccount("hero-5");
  created.push(account.id);
  return { id: account.id, client: stack.client.account(account.id) };
}

type Row = { beach_id: string; surfing: number; filming: number; lifetime_minutes: number };
async function totals() {
  const { data, error } = await guest.rpc("beach_activity");
  assert.ifError(error);
  return Object.fromEntries((data as Row[]).map((row) => [row.beach_id, row]));
}
async function counts(beach: string) {
  const row = (await totals())[beach];
  return [row.surfing - baseline[beach].surfing, row.filming - baseline[beach].filming];
}
// Totals added since this run began, so other people's check-ins are left alone.
let baseline: Record<string, Row>;
const total = (all: Record<string, Row>) => Object.values(all).reduce((sum, row) => sum + row.surfing + row.filming, 0);
const rows = (id: string) => Number(sql("select count(*) from beachhero_private.beach_check_ins where account_id = :'id';", { id }));
const mine = async (client: Client) => {
  const { data, error } = await client.rpc("my_beach_check_in");
  assert.ifError(error);
  return (data as { beach_id: string; activity: string; expires_at: string }[])[0];
};
const checkIn = (client: Client, beach: string, activity: string) =>
  client.rpc("check_in_to_beach", { p_beach_id: beach, p_activity: activity });
const checkInFor = (client: Client, beach: string, activity: string, hours: unknown) =>
  client.rpc("check_in_to_beach", { p_beach_id: beach, p_activity: activity, p_hours: hours });
const stored = (id: string) => sql(`select activity || ':' || coalesce(hours::text, 'legacy') || ':'
  || round(extract(epoch from expires_at - clock_timestamp()) / 60) from beachhero_private.beach_check_ins where account_id = :'id';`, { id });
const HOUR = 3_600_000;
const lasts = async (client: Client) => Date.parse((await mine(client)).expires_at) - Date.now();

let first: Actor;
let second: Actor;
before(async () => {
  stack = await startStack();
  sql = stack.sql;
  guest = stack.client.anon();
  admin = stack.client.admin();
  baseline = await totals();
  first = await actor();
  second = await actor();
});
after(async () => {
  try {
    for (const id of created) await deleteAccountAndMedia(stack.operator, stack.store, id);
  } finally {
    await stack?.stop();
  }
});

test("HERO-5: guests read two totals per beach and nothing else", async () => {
  const all = await totals();
  assert.equal(CHECK_IN_BEACHES.length, 59);
  assert.deepEqual(Object.keys(all).sort(), CHECK_IN_BEACHES);
  assert.deepEqual(Object.keys(all.pavones).sort(), ["beach_id", "filming", "lifetime_minutes", "surfing"]);
  assert.equal(sql(`select column_default from information_schema.columns where table_schema = 'beachhero_private'
    and table_name = 'check_in_settings' and column_name = 'lifetime';`, {}), "'02:00:00'::interval");
  for (const [name, args] of [["my_beach_check_in", {}], ["check_out_of_beach", {}],
    ["check_in_to_beach", { p_beach_id: "pavones", p_activity: "surfing" }],
    ["check_in_to_beach", { p_beach_id: "pavones", p_activity: "surfing", p_hours: 2 }]] as const) {
    assert.ok((await guest.rpc(name, args)).error, `guest ${name}`);
  }
  for (const client of [guest, first.client]) {
    assert.ok((await client.from("beach_check_ins").select("*")).error);
    assert.ok((await client.schema("beachhero_private").from("beach_check_ins").select("*")).error);
  }
  assert.equal(sql(`select string_agg(column_name, ',' order by column_name) from information_schema.columns
    where table_schema = 'beachhero_private' and table_name = 'beach_check_ins';`, {}),
  "account_id,activity,beach_id,expires_at,hours");
});

test("HERO-5: one account counts once through repeats, activity changes, moves and checkout", async () => {
  assert.ifError((await checkIn(first.client, "pavones", "surfing")).error);
  assert.ifError((await checkIn(first.client, "pavones", "surfing")).error);
  assert.deepEqual(await counts("pavones"), [1, 0]);
  assert.ifError((await checkIn(second.client, "pavones", "surfing")).error);
  assert.deepEqual(await counts("pavones"), [2, 0]);
  assert.ifError((await checkIn(first.client, "pavones", "filming")).error);
  assert.deepEqual(await counts("pavones"), [1, 1]);
  assert.ifError((await checkIn(first.client, "dominical", "filming")).error);
  assert.deepEqual(await counts("pavones"), [1, 0]);
  assert.deepEqual(await counts("dominical"), [0, 1]);
  assert.equal((await mine(first.client)).beach_id, "dominical");
  assert.equal((await mine(second.client)).beach_id, "pavones", "each account sees only its own");
  for (const client of [first.client, second.client, first.client]) {
    assert.ifError((await client.rpc("check_out_of_beach")).error);
  }
  assert.deepEqual(await counts("pavones"), [0, 0]);
  assert.deepEqual(await counts("dominical"), [0, 0]);
  assert.equal(await mine(first.client), undefined);
});

test("HERO-5: unknown beaches and activities are refused without changing a check-in", async () => {
  assert.ifError((await checkIn(first.client, "uvita", "surfing")).error);
  for (const [beach, activity] of [["zancudo", "surfing"], ["pavones", "swimming"], ["pavones", null]] as const) {
    assert.equal((await checkIn(first.client, beach, activity as string)).error?.code, "22023");
  }
  assert.equal((await mine(first.client)).beach_id, "uvita");
  assert.ifError((await first.client.rpc("check_out_of_beach")).error);
});

test("HERO-5: every catalogue beach takes check-ins, like the five pilot beaches", async () => {
  // 20261215000000_catalogue_beaches.sql made the 54 spots beaches; 20261216000000_playa_hermosa_osa_check_in.sql
  // and 20261219000000_all_beaches_check_in.sql turned on their check-ins.
  assert.ifError((await checkIn(first.client, "uvita", "surfing")).error);
  for (const beach of [NOSARA, BURICA]) {
    assert.equal(sql("select count(*) from public.beaches where id = :'beach';", { beach }), "1");
    assert.ifError((await checkIn(first.client, beach, "surfing")).error, `check-in at ${beach}`);
    assert.equal((await mine(first.client)).beach_id, beach);
    assert.deepEqual(await counts(beach), [1, 0]);
    assert.ifError((await checkInFor(first.client, beach, "filming", 2)).error, `timed check-in at ${beach}`);
    assert.deepEqual(await counts(beach), [0, 1]);
  }
  assert.deepEqual(await counts(NOSARA), [0, 0], "moving to Punta Burica leaves Nosara");
  assert.deepEqual(await counts("uvita"), [0, 0], "moving to a catalogue beach leaves Playa Chaman");
  assert.deepEqual(Object.keys(await totals()).sort(), CHECK_IN_BEACHES);
  assert.ifError((await checkIn(first.client, HERMOSA, "filming")).error);
  assert.equal((await mine(first.client)).beach_id, HERMOSA);
  assert.deepEqual(await counts(HERMOSA), [0, 1]);
  assert.deepEqual(await counts(BURICA), [0, 0]);
  // A place that is not a beach is still refused, and leaves the check-in where it was.
  assert.equal((await checkIn(first.client, "caldera-jetty", "surfing")).error?.code, "22023");
  assert.equal((await mine(first.client)).beach_id, HERMOSA);
  assert.ifError((await first.client.rpc("check_out_of_beach")).error);
  assert.deepEqual(await counts(HERMOSA), [0, 0]);
});

test("HERO-5: concurrent requests leave exactly one check-in", async () => {
  const beaches = ["pavones", "dominical", "uvita", "tamarindo", "santa-teresa"];
  const results = await Promise.all(Array.from({ length: 30 }, (_, index) =>
    checkIn(first.client, beaches[index % 5], index % 2 ? "surfing" : "filming")));
  for (const result of results) assert.ifError(result.error);
  assert.equal(rows(first.id), 1);
  assert.equal(total(await totals()) - total(baseline), 1);
  assert.ifError((await first.client.rpc("check_out_of_beach")).error);
});

test("HERO-5: an expired check-in stops counting, is purged, and can be renewed", async () => {
  const start = Date.now();
  assert.ifError((await checkIn(first.client, "tamarindo", "surfing")).error);
  const lifetime = Date.parse((await mine(first.client)).expires_at) - start;
  const configured = baseline.tamarindo.lifetime_minutes * 60_000;
  assert.ok(Math.abs(lifetime - configured) < 60_000, `configured lifetime, got ${lifetime}`);
  sql("update beachhero_private.beach_check_ins set expires_at = now() - interval '1 second' where account_id = :'id';", { id: first.id });
  assert.deepEqual(await counts("tamarindo"), [0, 0]);
  assert.equal(await mine(first.client), undefined);
  assert.equal(rows(first.id), 1);
  assert.ifError((await checkIn(second.client, "pavones", "surfing")).error);
  assert.equal(rows(first.id), 0, "another check-in purges expired rows");
  assert.ifError((await checkIn(first.client, "tamarindo", "surfing")).error);
  assert.deepEqual(await counts("tamarindo"), [1, 0]);
});

test("HERO-5: an operator can change the lifetime within bounds; clients cannot", async () => {
  // One rolled-back transaction: nothing outside it ever sees the new value.
  const seconds = sql(`begin;
    update beachhero_private.check_in_settings set lifetime = interval '45 minutes';
    select set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', :'id'::text)::text, true);
    select round(extract(epoch from public.check_in_to_beach('tamarindo', 'surfing') - pg_catalog.clock_timestamp()));
    rollback;`, { id: first.id }).split("\n").at(-1);
  assert.ok(Math.abs(Number(seconds) - 45 * 60) < 5, `45 minute check-in, got ${seconds}`);
  assert.throws(() => sql(`begin; update beachhero_private.check_in_settings set lifetime = interval '2 days'; rollback;`, {}),
    /check constraint/i);
  // Permission probes that cannot touch the real setting even if allowed: a
  // rolled-back transaction, and an API filter that matches no row.
  assert.throws(() => sql(`begin; set local role authenticated;
    update beachhero_private.check_in_settings set lifetime = interval '9 hours'; rollback;`, {}), /permission denied/i);
  assert.ok((await first.client.schema("beachhero_private").from("check_in_settings").update({ lifetime: "9 hours" })
    .eq("lifetime", "00:00:00")).error);
  assert.equal((await totals()).pavones.lifetime_minutes, baseline.pavones.lifetime_minutes);
});

test("HERO-5: account deletion removes the count and a stale session cannot add it back", async () => {
  const leaving = await actor();
  assert.ifError((await checkIn(leaving.client, "santa-teresa", "filming")).error);
  assert.deepEqual(await counts("santa-teresa"), [0, 1]);
  const [, ...racing] = await Promise.all([
    admin.rpc("begin_account_deletion", { p_user_id: leaving.id }).then((result) => assert.ifError(result.error)),
    ...Array.from({ length: 8 }, () => checkIn(leaving.client, "santa-teresa", "surfing")),
  ]);
  for (const result of racing) assert.ok(!result.error || result.error.code === "42501", result.error?.message);
  assert.deepEqual(await counts("santa-teresa"), [0, 0]);
  assert.equal(rows(leaving.id), 0);
  assert.equal((await checkIn(leaving.client, "santa-teresa", "surfing")).error?.code, "42501");
  assert.equal((await leaving.client.rpc("check_out_of_beach")).error?.code, "42501");
});

test("HERO-5 durations: surfing 1 and 4 hours, behind a camera 1 and 8, each from the database's own clock", async () => {
  for (const client of [first.client, second.client]) assert.ifError((await client.rpc("check_out_of_beach")).error);
  for (const [activity, hours] of [["surfing", 1], ["surfing", 4], ["filming", 1], ["filming", 8], ["surfing", 2]] as const) {
    const { data, error } = await checkInFor(first.client, "pavones", activity, hours);
    assert.ifError(error);
    const left = await lasts(first.client);
    assert.ok(Math.abs(left - hours * HOUR) < 60_000, `${activity} ${hours} h lasts ${left} ms`);
    assert.equal(Date.parse(String(data)), Date.parse((await mine(first.client)).expires_at), "the returned expiry is the stored one");
    assert.equal(stored(first.id), `${activity}:${hours}:${hours * 60}`);
    assert.equal(rows(first.id), 1, "still one row for the account");
  }
  assert.deepEqual(await counts("pavones"), [1, 0]);
  assert.ifError((await first.client.rpc("check_out_of_beach")).error);
});

test("HERO-5 durations: overflow and invalid values are refused and the check-in stays as it was", async () => {
  assert.ifError((await checkInFor(first.client, "uvita", "filming", 3)).error);
  const before = (await mine(first.client)).expires_at;
  const refused: [string, unknown, string][] = [
    ["surfing", 5, "22023"], ["surfing", 8, "22023"], ["surfing", 0, "22023"], ["filming", 9, "22023"],
    ["filming", 0, "22023"], ["filming", -1, "22023"], ["filming", null, "22023"], ["filming", 32767, "22023"],
    ["filming", 2 ** 31, "22003"], ["filming", 1.5, "22P02"], ["filming", "two", "22P02"],
  ];
  for (const [activity, hours, code] of refused) {
    const { error } = await checkInFor(first.client, "uvita", activity, hours);
    assert.equal(error?.code, code, `${activity} ${JSON.stringify(hours)}`);
  }
  assert.equal((await mine(first.client)).expires_at, before);
  assert.equal(stored(first.id).split(":").slice(0, 2).join(":"), "filming:3");
  // The table refuses a role and duration the functions would never write, whoever writes it.
  assert.throws(() => sql("update beachhero_private.beach_check_ins set activity = 'surfing', hours = 8 where account_id = :'id';", { id: first.id }),
    /beach_check_ins_hours_for_activity/);
  assert.throws(() => sql("update beachhero_private.beach_check_ins set hours = 9 where account_id = :'id';", { id: first.id }),
    /beach_check_ins_hours_for_activity/);
  assert.ifError((await first.client.rpc("check_out_of_beach")).error);
});

test("HERO-5 durations: switching role keeps an allowed duration and refuses one beyond the new role's limit", async () => {
  assert.ifError((await checkInFor(first.client, "dominical", "filming", 8)).error);
  assert.equal((await checkInFor(first.client, "dominical", "surfing", 8)).error?.code, "22023");
  assert.equal(stored(first.id).split(":").slice(0, 2).join(":"), "filming:8", "the refused switch changed nothing");
  assert.ifError((await checkInFor(first.client, "dominical", "surfing", 4)).error);
  assert.equal(stored(first.id), "surfing:4:240");
  assert.deepEqual(await counts("dominical"), [1, 0]);
  assert.ifError((await checkInFor(first.client, "dominical", "filming", 4)).error);
  assert.deepEqual(await counts("dominical"), [0, 1]);
  assert.ifError((await first.client.rpc("check_out_of_beach")).error);
});

test("HERO-5 durations: a chosen-duration check-in really expires, and checkout ends it at once", async () => {
  assert.ifError((await checkInFor(second.client, "santa-teresa", "filming", 8)).error);
  assert.deepEqual(await counts("santa-teresa"), [0, 1]);
  sql("update beachhero_private.beach_check_ins set expires_at = clock_timestamp() + interval '2 seconds' where account_id = :'id';", { id: second.id });
  assert.deepEqual(await counts("santa-teresa"), [0, 1]);
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  assert.deepEqual(await counts("santa-teresa"), [0, 0], "expired by the database clock, nobody had to act");
  assert.equal(await mine(second.client), undefined);
  assert.ifError((await checkInFor(second.client, "santa-teresa", "surfing", 1)).error);
  assert.deepEqual(await counts("santa-teresa"), [1, 0]);
  assert.ifError((await second.client.rpc("check_out_of_beach")).error);
  assert.deepEqual(await counts("santa-teresa"), [0, 0]);
  assert.equal(rows(second.id), 0);
});

test("HERO-5 durations: the old two-argument call keeps working, capped at the role's maximum", async () => {
  // A chosen duration first, then the old app's call: the row becomes a legacy one with the default lifetime.
  assert.ifError((await checkInFor(first.client, "tamarindo", "filming", 7)).error);
  assert.ifError((await checkIn(first.client, "tamarindo", "surfing")).error);
  assert.equal(stored(first.id), `surfing:legacy:${baseline.tamarindo.lifetime_minutes}`);
  assert.equal(rows(first.id), 1);
  // An operator lifetime longer than the role allows is capped for that role (rolled back).
  const minutes = sql(`begin;
    update beachhero_private.check_in_settings set lifetime = interval '6 hours';
    select set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', :'id'::text)::text, true);
    select round(extract(epoch from public.check_in_to_beach('tamarindo', 'surfing') - pg_catalog.clock_timestamp()) / 60)
      || ',' || round(extract(epoch from public.check_in_to_beach('tamarindo', 'filming') - pg_catalog.clock_timestamp()) / 60);
    rollback;`, { id: first.id }).split("\n").at(-1);
  assert.equal(minutes, "240,360");
  assert.ifError((await first.client.rpc("check_out_of_beach")).error);
});

test("HERO-5 durations: the migration keeps check-ins made before it, and both calls work after it", { timeout: 120_000 }, async () => {
  const db = await startPostgres({ migrations: false });
  const before = mkdtempSync(join(tmpdir(), "bh-check-in-durations-"));
  const client = new pg.Client({ connectionString: db.adminUrl });
  try {
    const all = readdirSync(migrationsDirectory).filter((name) => name.endsWith(".sql")).sort();
    const target = all.indexOf("20261211090000_check_in_durations.sql");
    assert.ok(target > 0);
    for (const name of all.slice(0, target)) copyFileSync(join(migrationsDirectory, name), join(before, name));
    await migrate(db.adminUrl, { directory: `${before}/` });
    await client.connect();
    const people = ["70500000-0000-4000-8000-000000000001", "70500000-0000-4000-8000-000000000002"];
    await client.query(`insert into auth.users (id, aud, role, email)
      select id::uuid, 'authenticated', 'authenticated', id || '@example.test' from unnest($1::text[]) as people(id)`, [people]);
    const as = async (id: string, statement: string) => {
      await client.query("begin");
      try {
        await client.query("select set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', $1::text)::text, true)", [id]);
        await client.query("set local role authenticated");
        const result = await client.query(statement);
        await client.query("commit");
        return result.rows;
      } catch (error) { await client.query("rollback"); throw error; }
    };
    await as(people[0], "select public.check_in_to_beach('pavones', 'surfing')");
    await as(people[1], "select public.check_in_to_beach('pavones', 'filming')");
    const old = (await client.query("select account_id, expires_at from beachhero_private.beach_check_ins order by account_id")).rows;

    assert.deepEqual(await migrate(db.adminUrl), all.slice(target).map((name) => name.slice(0, 14)),
      "only this migration and later ones are applied");
    const kept = (await client.query("select account_id, expires_at, hours from beachhero_private.beach_check_ins order by account_id")).rows;
    assert.deepEqual(kept, old.map((row) => ({ ...row, hours: null })), "existing check-ins keep their expiry");
    const totals = (await client.query("select surfing, filming from public.beach_activity() where beach_id = 'pavones'")).rows[0];
    assert.deepEqual(totals, { surfing: 1, filming: 1 });
    assert.equal((await as(people[0], "select beach_id from public.my_beach_check_in()"))[0].beach_id, "pavones");

    await as(people[0], "select public.check_in_to_beach('uvita', 'surfing')");
    await as(people[1], "select public.check_in_to_beach('uvita', 'filming', 8)");
    assert.deepEqual((await client.query(`select activity, hours from beachhero_private.beach_check_ins order by account_id`)).rows,
      [{ activity: "surfing", hours: null }, { activity: "filming", hours: 8 }]);
    await assert.rejects(as(people[0], "select public.check_in_to_beach('uvita', 'surfing', 5)"), /Choose 1 to 4 hours/);
    await as(people[0], "select public.check_out_of_beach()");
    assert.equal((await client.query("select count(*)::int n from beachhero_private.beach_check_ins")).rows[0].n, 1);
    await assert.rejects(client.query("set role anon; select public.check_in_to_beach('uvita', 'surfing', 2)"), /permission denied/);
  } finally {
    await client.end().catch(() => undefined);
    rmSync(before, { recursive: true, force: true });
    db.stop();
  }
});
