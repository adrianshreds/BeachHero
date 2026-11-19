/**
 * HERO-81 authenticated API tests against local Supabase: concurrent shaka
 * requests, publication withdrawal racing new shakas, and access controls.
 * Also: two disposable accounts give, reload and withdraw independently,
 * then every fixture is deleted, including after a deliberately interrupted
 * setup. Synthetic @example.test accounts and bytes only.
 *
 *   npm run test:media-shakas
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  createAnonClient,
  localAnonKey,
  localSupabaseUrl,
  createServiceClient,
  createSignedInTestUser,
  type TestAppRole,
} from "./lib/supabase-test.ts";

type Summary = { shaka_count: number; viewer_has_shaka: boolean; viewer_is_owner: boolean };

async function summary(client: SupabaseClient, mediaId: string): Promise<Summary[]> {
  const { data, error } = await client.rpc("media_shaka_summary", { p_media_id: mediaId });
  assert.equal(error, null, error?.message);
  return (data ?? []) as Summary[];
}

// A page reload: a brand-new client with no shared state signs in again, so
// every value it reads comes from the database, not from the first session.
async function reloadSession(user: { email: string; password: string; userId: string }): Promise<SupabaseClient> {
  const client = createClient(localSupabaseUrl, localAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signedIn = await client.auth.signInWithPassword({ email: user.email, password: user.password });
  assert.equal(signedIn.error, null, signedIn.error?.message);
  assert.equal(signedIn.data.user?.id, user.userId, "reload must sign in the same account");
  return client;
}

const view = (shaka_count: number, viewer_has_shaka: boolean): Summary[] =>
  [{ shaka_count, viewer_has_shaka, viewer_is_owner: false }];

async function seedOwnerPublishedPhoto(owner: { client: SupabaseClient; userId: string }, beachId: string) {
  const admin = createServiceClient();
  const id = randomUUID();
  const path = `${owner.userId}/2026/${id}.jpg`;
  const bytes = Buffer.from(`hero81-shaka-bytes-${id}`);
  const up = await admin.storage.from("media-private").upload(path, bytes, { contentType: "image/jpeg", upsert: false });
  assert.equal(up.error, null, up.error?.message);
  const ins = await admin.from("media_assets").insert({
    id,
    photographer_id: owner.userId,
    beach_id: beachId,
    media_type: "photo",
    storage_bucket: "media-private",
    storage_path: path,
    visibility: "private",
    moderation_status: "pending",
    status: "ready",
    capture_local_date: "2026-07-01",
    declared_byte_size: bytes.length,
    content_type: "image/jpeg",
  });
  assert.equal(ins.error, null, ins.error?.message);
  const pub = await owner.client.rpc("publish_owned_media", { p_media_id: id });
  assert.equal(pub.error, null, pub.error?.message);
  return id;
}

type Account = { client: SupabaseClient; userId: string; email: string; password: string };
type SetupHooks = { beforePublish?: () => Promise<void> };

const fixtureBucket = "media-private";

// One test's fixtures. Every fixture is recorded before the call that creates
// it, so cleanup covers a partial setup: an account whose sign-in failed, an
// object whose upload failed half-way, a media row whose publish failed.
function createFixtureRun(admin: SupabaseClient) {
  const bucket = fixtureBucket;
  const accountIds: string[] = [];
  const state: { mediaId?: string; storagePath?: string } = {};

  async function createAccount(label: string, roles: TestAppRole[]): Promise<Account> {
    const email = `${label}-${randomUUID()}@example.test`;
    const password = "SurfCode1";
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.data.user?.id) accountIds.push(created.data.user.id);
    assert.equal(created.error, null, created.error?.message);
    const userId = created.data.user!.id;
    for (const role of roles) {
      const roleInsert = await admin.from("user_roles").insert({ user_id: userId, role });
      assert.equal(roleInsert.error, null, roleInsert.error?.message);
    }
    const client = await reloadSession({ email, password, userId });
    return { client, userId, email, password };
  }

  async function seedPublishedPhoto(owner: Account, beachId: string, hooks: SetupHooks = {}): Promise<string> {
    const id = randomUUID();
    const path = `${owner.userId}/2026/${id}.jpg`;
    state.mediaId = id;
    state.storagePath = path;
    const bytes = Buffer.from(`hero81-2u-bytes-${id}`);
    const up = await admin.storage.from(bucket).upload(path, bytes, { contentType: "image/jpeg", upsert: false });
    assert.equal(up.error, null, up.error?.message);
    const ins = await admin.from("media_assets").insert({
      id,
      photographer_id: owner.userId,
      beach_id: beachId,
      media_type: "photo",
      storage_bucket: bucket,
      storage_path: path,
      visibility: "private",
      moderation_status: "pending",
      status: "ready",
      capture_local_date: "2026-07-01",
      declared_byte_size: bytes.length,
      content_type: "image/jpeg",
    });
    assert.equal(ins.error, null, ins.error?.message);
    await hooks.beforePublish?.();
    const pub = await owner.client.rpc("publish_owned_media", { p_media_id: id });
    assert.equal(pub.error, null, pub.error?.message);
    return id;
  }

  // Each step runs whatever happened before it, and each failure is kept.
  async function cleanUp(): Promise<string[]> {
    const { mediaId, storagePath } = state;
    const problems: string[] = [];
    const step = async (what: string, fn: () => Promise<void>) => {
      try { await fn(); } catch (e) { problems.push(`${what}: ${e instanceof Error ? e.message : String(e)}`); }
    };
    if (mediaId) {
      await step("delete media row", async () => {
        const del = await admin.from("media_assets").delete().eq("id", mediaId);
        if (del.error) throw new Error(del.error.message);
      });
    }
    if (storagePath) {
      await step("delete stored object", async () => {
        const rm = await admin.storage.from(bucket).remove([storagePath]);
        if (rm.error) throw new Error(rm.error.message);
      });
    }
    for (const userId of accountIds) {
      await step(`delete account ${userId}`, async () => {
        const { error } = await admin.auth.admin.deleteUser(userId);
        if (error) throw new Error(error.message);
      });
    }

    // Absence is checked even when a delete above reported an error.
    if (mediaId) {
      await step("media row absent", async () => {
        const left = await admin.from("media_assets").select("id").eq("id", mediaId);
        if (left.error) throw new Error(left.error.message);
        assert.deepEqual(left.data, [], `media row ${mediaId} still exists`);
      });
    }
    if (storagePath) {
      await step("stored object absent", async () => {
        const slash = storagePath.lastIndexOf("/");
        const dir = storagePath.slice(0, slash);
        const name = storagePath.slice(slash + 1);
        const listed = await admin.storage.from(bucket).list(dir, { search: name, limit: 100 });
        if (listed.error) throw new Error(listed.error.message);
        assert.deepEqual((listed.data ?? []).filter(o => o.name === name), [], `object ${bucket}/${storagePath} still listed`);
        const dl = await admin.storage.from(bucket).download(storagePath);
        assert.equal(dl.data, null, `object ${bucket}/${storagePath} still downloads`);
        assert.ok(dl.error, `object ${bucket}/${storagePath} download must fail`);
      });
    }
    for (const userId of accountIds) {
      await step(`account ${userId} absent`, async () => {
        const gone = await admin.auth.admin.getUserById(userId);
        assert.equal(gone.data.user, null, `account ${userId} still exists`);
        assert.ok(gone.error, `account ${userId} lookup must report an error`);
        assert.equal(gone.error.status, 404, `account ${userId}: expected 404, got ${gone.error.status} ${gone.error.message}`);
        assert.match(`${gone.error.code ?? ""} ${gone.error.message}`, /user[_ ]not[_ ]found/i,
          `account ${userId}: expected user not found, got ${gone.error.code} ${gone.error.message}`);
      });
    }
    return problems;
  }

  return { bucket, accountIds, state, createAccount, seedPublishedPhoto, cleanUp };
}

describe("HERO-81 media shakas API", () => {
  it("keeps one shaka per account under concurrency and enforces access controls", async () => {
    const admin = createServiceClient();
    const { data: beach, error: beachError } = await admin.from("beaches").select("id").eq("is_public", true).limit(1).single();
    assert.equal(beachError, null, beachError?.message);

    const owner = await createSignedInTestUser({ label: "hero81-owner", roles: [] });
    const fans = await Promise.all(
      Array.from({ length: 5 }, (_, i) => createSignedInTestUser({ label: `hero81-fan${i}`, roles: ["surfer"] })),
    );
    const mediaId = await seedOwnerPublishedPhoto(owner, beach!.id);

    // Anonymous visitor: sees the count, cannot give, cannot read the table.
    const anon = createAnonClient();
    assert.deepEqual(await summary(anon, mediaId), [{ shaka_count: 0, viewer_has_shaka: false, viewer_is_owner: false }]);
    assert.ok((await anon.rpc("give_media_shaka", { p_media_id: mediaId })).error, "anon must not give a shaka");
    assert.ok((await anon.rpc("withdraw_media_shaka", { p_media_id: mediaId })).error, "anon must not withdraw a shaka");
    const anonRead = await anon.from("media_shakas").select("*");
    assert.ok(anonRead.error || (anonRead.data?.length ?? 0) === 0, "anon must not read media_shakas");

    // Same account, 12 concurrent gives: all succeed, exactly one shaka.
    const same = await Promise.all(
      Array.from({ length: 12 }, () => fans[0].client.rpc("give_media_shaka", { p_media_id: mediaId })),
    );
    for (const r of same) assert.equal(r.error, null, r.error?.message);
    assert.equal((await summary(fans[0].client, mediaId))[0].shaka_count, 1);
    assert.equal((await summary(fans[0].client, mediaId))[0].viewer_has_shaka, true);

    // Five accounts concurrently: five shakas.
    const many = await Promise.all(fans.map(f => f.client.rpc("give_media_shaka", { p_media_id: mediaId })));
    for (const r of many) assert.equal(r.error, null, r.error?.message);
    assert.equal((await summary(anon, mediaId))[0].shaka_count, 5);

    // Concurrent gives and withdrawals from one account settle to one consistent state.
    const mixed = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        fans[1].client.rpc(i % 2 ? "withdraw_media_shaka" : "give_media_shaka", { p_media_id: mediaId })),
    );
    for (const r of mixed) assert.equal(r.error, null, r.error?.message);
    const settled = (await summary(fans[1].client, mediaId))[0];
    assert.equal(settled.shaka_count, settled.viewer_has_shaka ? 5 : 4);
    await fans[1].client.rpc("give_media_shaka", { p_media_id: mediaId });

    // Concurrent withdrawals: idempotent.
    const withdrawals = await Promise.all(
      Array.from({ length: 6 }, () => fans[2].client.rpc("withdraw_media_shaka", { p_media_id: mediaId })),
    );
    for (const r of withdrawals) assert.equal(r.error, null, r.error?.message);
    assert.equal((await summary(anon, mediaId))[0].shaka_count, 4);
    assert.equal((await summary(fans[2].client, mediaId))[0].viewer_has_shaka, false);

    // Owner cannot shaka own media; direct table writes are denied.
    const own = await owner.client.rpc("give_media_shaka", { p_media_id: mediaId });
    assert.match(own.error?.message ?? "", /your own media/);
    assert.deepEqual(await summary(owner.client, mediaId), [{ shaka_count: 4, viewer_has_shaka: false, viewer_is_owner: true }]);
    const direct = await fans[3].client.from("media_shakas").insert({ media_id: mediaId, user_id: fans[4].userId });
    assert.ok(direct.error, "direct insert must be denied");
    const directDelete = await fans[3].client.from("media_shakas").delete().eq("media_id", mediaId).select();
    assert.ok(directDelete.error || (directDelete.data?.length ?? 0) === 0, "direct delete must be denied");
    assert.equal((await summary(anon, mediaId))[0].shaka_count, 4);

    // Publication withdrawal racing new shakas: afterwards nothing is visible,
    // new shakas are refused, and every refused request left no row.
    const late = await Promise.all(
      Array.from({ length: 3 }, () => createSignedInTestUser({ label: "hero81-late", roles: ["surfer"] })),
    );
    const race = await Promise.all([
      owner.client.rpc("withdraw_owned_media_publication", { p_media_id: mediaId }),
      ...late.map(l => l.client.rpc("give_media_shaka", { p_media_id: mediaId })),
    ]);
    assert.equal(race[0].error, null, race[0].error?.message);
    const lateResults = race.slice(1);
    for (const r of lateResults) {
      if (r.error) assert.match(r.error.message, /not available for shakas/);
    }
    assert.deepEqual(await summary(anon, mediaId), [], "withdrawn media must show no shaka summary");
    const afterWithdraw = await late[0].client.rpc("give_media_shaka", { p_media_id: mediaId });
    assert.match(afterWithdraw.error?.message ?? "", /not available for shakas/);
    // Own withdrawal still works on unpublished media.
    const ownWithdraw = await fans[4].client.rpc("withdraw_media_shaka", { p_media_id: mediaId });
    assert.equal(ownWithdraw.error, null, ownWithdraw.error?.message);
    assert.deepEqual(ownWithdraw.data, []);

    // Republish: the count equals the kept shakas plus exactly the racing
    // gives that succeeded (each refused give wrote nothing).
    const repub = await owner.client.rpc("publish_owned_media", { p_media_id: mediaId });
    assert.equal(repub.error, null, repub.error?.message);
    const acceptedLate = lateResults.filter(r => !r.error).length;
    assert.equal((await summary(anon, mediaId))[0].shaka_count, 3 + acceptedLate);
    for (const [i, l] of late.entries()) {
      assert.equal((await summary(l.client, mediaId))[0].viewer_has_shaka, !lateResults[i].error,
        "a late give's visible state must match its reported result");
    }
  });

  it("two accounts give, reload and withdraw shakas independently, then fixtures are removed", async () => {
    const admin = createServiceClient();
    const run = createFixtureRun(admin);
    const { createAccount, seedPublishedPhoto } = run;

    let failure: unknown;
    try {
      const { data: beach, error: beachError } = await admin.from("beaches").select("id").eq("is_public", true).limit(1).single();
      assert.equal(beachError, null, beachError?.message);

      const owner = await createAccount("hero81-2u-owner", []);
      const alice = await createAccount("hero81-2u-a", ["surfer"]);
      const bob = await createAccount("hero81-2u-b", ["surfer"]);
      const id = await seedPublishedPhoto(owner, beach!.id);
      const anon = createAnonClient();

      // Fresh published media: nobody has given a shaka.
      assert.deepEqual(await summary(alice.client, id), view(0, false));
      assert.deepEqual(await summary(bob.client, id), view(0, false));

      // A gives. A sees its own shaka; B sees the count but not as its own.
      const aGive = await alice.client.rpc("give_media_shaka", { p_media_id: id });
      assert.equal(aGive.error, null, aGive.error?.message);
      assert.deepEqual(aGive.data, view(1, true), "give returns the giver's new state");
      assert.deepEqual(await summary(bob.client, id), view(1, false));

      // B gives independently.
      const bGive = await bob.client.rpc("give_media_shaka", { p_media_id: id });
      assert.equal(bGive.error, null, bGive.error?.message);
      assert.deepEqual(bGive.data, view(2, true));
      assert.deepEqual(await summary(alice.client, id), view(2, true));

      // Both reload: the state survives a brand-new session for each account
      // and a signed-out visitor sees the same count.
      const aliceReloaded = await reloadSession(alice);
      const bobReloaded = await reloadSession(bob);
      assert.deepEqual(await summary(aliceReloaded, id), view(2, true));
      assert.deepEqual(await summary(bobReloaded, id), view(2, true));
      assert.deepEqual(await summary(anon, id), view(2, false));

      // A withdraws from the reloaded session. Only A's shaka goes.
      const aWithdraw = await aliceReloaded.rpc("withdraw_media_shaka", { p_media_id: id });
      assert.equal(aWithdraw.error, null, aWithdraw.error?.message);
      assert.deepEqual(aWithdraw.data, view(1, false), "withdraw returns the withdrawer's new state");
      // A repeated withdrawal is a no-op and cannot touch B's shaka.
      const aAgain = await aliceReloaded.rpc("withdraw_media_shaka", { p_media_id: id });
      assert.equal(aAgain.error, null, aAgain.error?.message);
      assert.deepEqual(aAgain.data, view(1, false));
      assert.deepEqual(await summary(bobReloaded, id), view(1, true), "A's withdrawal must not remove B's shaka");

      // Reload again: A's withdrawal and B's shaka both persist.
      assert.deepEqual(await summary(await reloadSession(alice), id), view(1, false));
      assert.deepEqual(await summary(await reloadSession(bob), id), view(1, true));

      // B withdraws; A gives again from its original session. Each account
      // controls only its own shaka.
      const bWithdraw = await bobReloaded.rpc("withdraw_media_shaka", { p_media_id: id });
      assert.equal(bWithdraw.error, null, bWithdraw.error?.message);
      assert.deepEqual(bWithdraw.data, view(0, false));
      const aRegive = await alice.client.rpc("give_media_shaka", { p_media_id: id });
      assert.equal(aRegive.error, null, aRegive.error?.message);
      assert.deepEqual(aRegive.data, view(1, true));
      assert.deepEqual(await summary(await reloadSession(bob), id), view(1, false));

      // A withdraws: back to zero for everyone, after another reload.
      const aFinal = await alice.client.rpc("withdraw_media_shaka", { p_media_id: id });
      assert.equal(aFinal.error, null, aFinal.error?.message);
      assert.deepEqual(aFinal.data, view(0, false));
      assert.deepEqual(await summary(await reloadSession(alice), id), view(0, false));
      assert.deepEqual(await summary(await reloadSession(bob), id), view(0, false));
      assert.deepEqual(await summary(anon, id), view(0, false));
      assert.deepEqual(await summary(owner.client, id),
        [{ shaka_count: 0, viewer_has_shaka: false, viewer_is_owner: true }]);
    } catch (e) {
      failure = e;
    }

    const problems = await run.cleanUp();
    if (failure !== undefined) {
      // Report the test failure, plus any fixture left behind.
      if (problems.length) {
        throw new AggregateError([failure, new Error(`fixture cleanup: ${problems.join("; ")}`)],
          "two-account shaka test failed and fixture cleanup also failed");
      }
      throw failure;
    }
    assert.deepEqual(problems, [], "fixture cleanup failed");
  });

  it("an interrupted shaka setup still removes the accounts, photo row and stored object it created", async () => {
    const admin = createServiceClient();
    const run = createFixtureRun(admin);
    // Deterministic failure: setup stops after both accounts, the stored object
    // and the media row exist, before the photo is published.
    const injected = new Error("HERO-81 injected setup failure before publish");
    const seen: { accounts: number; rows: number; downloaded: boolean } = { accounts: 0, rows: 0, downloaded: false };

    let failure: unknown;
    try {
      const { data: beach, error: beachError } = await admin.from("beaches").select("id").eq("is_public", true).limit(1).single();
      assert.equal(beachError, null, beachError?.message);
      const owner = await run.createAccount("hero81-int-owner", []);
      await run.createAccount("hero81-int-fan", ["surfer"]);
      await run.seedPublishedPhoto(owner, beach!.id, {
        beforePublish: async () => {
          // Prove each fixture really exists, so the absence checks after
          // cleanup are not vacuous.
          for (const userId of run.accountIds) {
            const found = await admin.auth.admin.getUserById(userId);
            assert.equal(found.error, null, found.error?.message);
            assert.equal(found.data.user?.id, userId);
            seen.accounts += 1;
          }
          const row = await admin.from("media_assets").select("id, visibility").eq("id", run.state.mediaId!);
          assert.equal(row.error, null, row.error?.message);
          assert.deepEqual(row.data, [{ id: run.state.mediaId, visibility: "private" }]);
          seen.rows = row.data!.length;
          const dl = await admin.storage.from(run.bucket).download(run.state.storagePath!);
          assert.equal(dl.error, null, dl.error?.message);
          seen.downloaded = dl.data !== null;
          throw injected;
        },
      });
      assert.fail("setup must not continue past the injected failure");
    } catch (e) {
      failure = e;
    }

    const problems = await run.cleanUp();
    if (failure !== injected) {
      // Anything other than the injected error is a real failure.
      throw new AggregateError([failure, ...problems.map(p => new Error(`fixture cleanup: ${p}`))],
        "interrupted shaka setup failed before the injected point");
    }
    assert.deepEqual(seen, { accounts: 2, rows: 1, downloaded: true }, "every fixture existed before the failure");
    assert.equal(run.accountIds.length, 2);
    assert.ok(run.state.mediaId && run.state.storagePath, "the media row and object were recorded");
    assert.deepEqual(problems, [], "cleanup after an interrupted setup left fixtures behind");
  });
});
