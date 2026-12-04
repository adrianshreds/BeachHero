// HERO-5 check-ins against a disposable local stack. Synthetic accounts only.
// Writes are limited to the accounts made here; settings are changed only inside
// rolled-back transactions; totals are compared with what was there before.
// Env: NEXT_PUBLIC_SUPABASE_URL, a publishable key, SUPABASE_SERVICE_ROLE_KEY
// and SUPABASE_DB_URL.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { signInFixtureByEmail } from "./lib/email-auth.mts";
import { loopbackOrigin, pinnedFetch } from "./lib/integration-url-policy.mts";
import { createFixtureSql } from "./lib/lifecycle-fixture-sql.mts";

const url = loopbackOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", "NEXT_PUBLIC_SUPABASE_URL");
const publicKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
assert.ok(publicKey && serviceKey, "Local Supabase keys are required");
const sql = createFixtureSql(process.env.SUPABASE_DB_URL ?? "");
const options = { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: pinnedFetch(url) } };
const admin = createClient(url, serviceKey, options);
const guest = createClient(url, publicKey, options);

type Actor = { id: string; client: SupabaseClient };
const created: string[] = [];

async function actor(): Promise<Actor> {
  const email = `hero-5-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  assert.ifError(error);
  assert.ok(data.user);
  created.push(data.user.id);
  const client = createClient(url, publicKey, options);
  await signInFixtureByEmail(admin, client, email);
  return { id: data.user.id, client };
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
const mine = async (client: SupabaseClient) => {
  const { data, error } = await client.rpc("my_beach_check_in");
  assert.ifError(error);
  return (data as { beach_id: string; activity: string; expires_at: string }[])[0];
};
const checkIn = (client: SupabaseClient, beach: string, activity: string) =>
  client.rpc("check_in_to_beach", { p_beach_id: beach, p_activity: activity });

let first: Actor;
let second: Actor;
before(async () => {
  baseline = await totals();
  first = await actor();
  second = await actor();
});
after(async () => {
  for (const id of created) await deleteAccountAndMedia(admin, id);
});

test("HERO-5: guests read two totals per beach and nothing else", async () => {
  const all = await totals();
  assert.deepEqual(Object.keys(all).sort(), ["dominical", "pavones", "santa-teresa", "tamarindo", "uvita"]);
  assert.deepEqual(Object.keys(all.pavones).sort(), ["beach_id", "filming", "lifetime_minutes", "surfing"]);
  assert.equal(sql(`select column_default from information_schema.columns where table_schema = 'beachhero_private'
    and table_name = 'check_in_settings' and column_name = 'lifetime';`, {}), "'02:00:00'::interval");
  for (const [name, args] of [["my_beach_check_in", {}], ["check_out_of_beach", {}],
    ["check_in_to_beach", { p_beach_id: "pavones", p_activity: "surfing" }]] as const) {
    assert.ok((await guest.rpc(name, args)).error, `guest ${name}`);
  }
  for (const client of [guest, first.client]) {
    assert.ok((await client.from("beach_check_ins").select("*")).error);
    assert.ok((await client.schema("beachhero_private").from("beach_check_ins").select("*")).error);
  }
  assert.equal(sql(`select string_agg(column_name, ',' order by column_name) from information_schema.columns
    where table_schema = 'beachhero_private' and table_name = 'beach_check_ins';`, {}),
  "account_id,activity,beach_id,expires_at");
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
    set local request.jwt.claim.sub = :'id';
    select round(extract(epoch from public.check_in_to_beach('tamarindo', 'surfing') - pg_catalog.clock_timestamp()));
    rollback;`, { id: first.id });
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
