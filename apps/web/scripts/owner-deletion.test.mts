/**
 * TES-3 offline: an owner's deletion of a hidden upload removes the hidden
 * original from Storage before the record, and keeps the record whenever
 * Storage cannot confirm. Account deletion touches no file until Auth confirms
 * the account is gone; its durable record is then retried until Storage
 * confirms, for that account's files only. Real action and library modules with
 * an in-memory Storage/table/Auth fake; synthetic ids only. The live versions
 * are in simple-mvp.integration.mts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadAppModule } from "./lib/load-app-module.ts";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const MEDIA = "00000000-0000-4000-8000-0000000000d1";
const VISIBLE = "00000000-0000-4000-8000-0000000000d2";
const FOREIGN = "00000000-0000-4000-8000-0000000000d3";
const own = (id: string, owner = OWNER) => `${owner}/2026/${id}.jpg`;
const hidden = (id: string) => `hidden/${id}/${id}.jpg`;

type Row = Record<string, unknown> & { id: string; photographer_id: string };
type State = { ok: boolean; message: string | null; redirectTo?: string; accountDeleted?: boolean };
type Actions = {
  deleteHiddenUploadAction(prev: State, fd: FormData): Promise<State>;
  deleteAccountAction(prev: State | null, fd: FormData): Promise<State>;
};

function world(objects: Record<string, string[]>, tables: Record<string, Array<Record<string, unknown>>> = {}) {
  const w = {
    objects: Object.fromEntries(["media-private", "media-public", "avatars"].map((b) => [b, new Set(objects[b] ?? [])])),
    tables: { media_assets: [] as Row[], user_roles: [], account_storage_cleanups: [], ...tables } as Record<string, Array<Record<string, unknown>>>,
    users: new Set([OWNER, OTHER]),
    log: [] as string[],
    onList: (_folder: string) => {},
    failRemove: false,
    /** Fails one location only: bucket, folder or path. */
    failRemoveFor: (() => false) as (bucket: string, path: string) => boolean,
    failList: false,
    failTable: "",
    failWrite: "",
    failWriteFor: (() => false) as (row: Record<string, unknown>) => boolean,
    onQuery: (() => {}) as (name: string) => void,
    onAccountRead: (): Promise<void> | void => {},
    /** What Auth answers for a user it does not have. */
    missingUser: { status: 404, code: "user_not_found" } as { status: number; code?: string },
    deleteUserError: false,
    commitDeleteUser: true,
    throwDeleteUser: false,
    /** Runs just before the account's records go: the last moment media can change. */
    beforeCascade: () => {},
    /** Runs once the account is gone, before the final sweep. */
    afterCascade: () => {},
    signOuts: 0,
  };
  const query = (name: string) => {
    w.onQuery(name);
    const filters: Array<(r: Record<string, unknown>) => boolean> = [];
    let del = false;
    let patch: Record<string, unknown> | null = null;
    let max = Infinity;
    let by = "id";
    const run = () => {
      if (w.failTable === name) return { data: null, error: { message: "synthetic" } };
      if (w.failWrite === name && (del || patch)) return { data: null, error: { message: "synthetic" } };
      const all = w.tables[name] ?? [];
      const hit = all.filter((r) => filters.every((f) => f(r))).sort((a, b) => String(a[by]).localeCompare(String(b[by])));
      if ((del || patch) && hit.some((r) => w.failWriteFor(r))) return { data: null, error: { message: "synthetic" } };
      if (patch) for (const r of hit) Object.assign(r, patch);
      if (del) {
        w.log.push(`delete ${name}`);
        w.tables[name] = all.filter((r) => !hit.includes(r));
      }
      return { data: hit.slice(0, max), error: null };
    };
    const q = {
      select: () => q,
      delete: () => { del = true; return q; },
      update: (p: Record<string, unknown>) => { patch = p; return q; },
      lte: (k: string, v: string) => { filters.push((r) => String(r[k]) <= v); return q; },
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return q; },
      in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return q; },
      neq: (k: string, v: unknown) => { filters.push((r) => r[k] !== v); return q; },
      gt: (k: string, v: string) => { filters.push((r) => String(r[k]) > v); return q; },
      order: (k: string) => { by = k; return q; },
      limit: (n: number) => { max = n; return q; },
      maybeSingle: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
      then: (done: (v: unknown) => unknown) => Promise.resolve(run()).then(done),
    };
    return q;
  };
  const admin = {
    from: query,
    storage: {
      from: (name: string) => ({
        async list(folder: string, o: { limit: number; offset?: number; search?: string }) {
          w.onList(folder);
          if (w.failList) return { data: null, error: new Error("synthetic 503") };
          const entries = new Map<string, { name: string; id: string | null }>();
          for (const path of w.objects[name]!) {
            if (!path.startsWith(`${folder}/`)) continue;
            const [head, ...rest] = path.slice(folder.length + 1).split("/");
            if (o.search && !head!.startsWith(o.search)) continue;
            entries.set(head!, { name: head!, id: rest.length ? null : path });
          }
          const sorted = [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
          const at = o.offset ?? 0;
          return { data: sorted.slice(at, at + o.limit), error: null };
        },
        async remove(paths: string[]) {
          if (w.failRemove) return { data: null, error: new Error("synthetic 503") };
          if (paths.some((p) => w.failRemoveFor(name, p))) return { data: null, error: new Error("synthetic 503") };
          for (const p of paths) { w.objects[name]!.delete(p); w.log.push(`remove ${name}/${p}`); }
          return { data: [], error: null };
        },
      }),
    },
    auth: {
      admin: {
        async deleteUser(id: string) {
          w.log.push("delete user");
          if (w.commitDeleteUser) {
            w.beforeCascade();
            // What migration 20261130110000's trigger does in the same transaction
            // (the real one is tested in supabase/tests/account_storage_cleanup.sql).
            const now = new Date().toISOString();
            w.tables.account_storage_cleanups!.push({
              user_id: id,
              media_ids: w.tables.media_assets!.filter((r) => r.photographer_id === id).map((r) => r.id),
              deleted_at: now,
              check_after: now,
            });
            w.users.delete(id);
            w.tables.media_assets = w.tables.media_assets!.filter((r) => r.photographer_id !== id);
            w.afterCascade();
          }
          if (w.throwDeleteUser) throw new Error("synthetic network failure");
          return { error: w.deleteUserError ? { message: "synthetic", status: 500 } : null };
        },
        async getUserById(id: string) {
          await w.onAccountRead();
          return w.users.has(id) ? { data: { user: { id } }, error: null } : { data: null, error: w.missingUser };
        },
      },
    },
  };
  return Object.assign(w, { admin });
}
const media = (id: string, owner = OWNER, moderation_status = "removed", extra = {}): Row =>
  ({ id, photographer_id: owner, storage_bucket: "media-private", storage_path: own(id, owner), moderation_status, ...extra });
const actions = (w: ReturnType<typeof world>, userId = OWNER) =>
  loadAppModule<Actions>("@/app/actions/owner-deletion", {
    client: { auth: { signOut: async () => { w.signOuts += 1; return { error: null }; } } },
    admin: w.admin,
    userId,
  });
const cleanup = (w: ReturnType<typeof world>, roles = ["moderator"]) =>
  loadAppModule<{ finishAccountCleanupsAction(): Promise<State> }>("@/app/actions/account-cleanup", {
    client: {},
    admin: w.admin,
    userId: OTHER,
    roles,
  });
function form(values: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
}
const idle: State = { ok: false, message: null };
const yes = (id: string) => form({ media_id: id, confirm: "yes" });
const left = (w: ReturnType<typeof world>) => Object.values(w.objects).flatMap((s) => [...s]).sort();

test("upload: hidden original is removed before the record; other media is untouched", async () => {
  const w = world(
    { "media-private": [hidden(MEDIA), own(VISIBLE), hidden(FOREIGN)] },
    { media_assets: [media(MEDIA), media(VISIBLE, OWNER, "approved"), media(FOREIGN, OTHER)] },
  );
  const r = await (await actions(w)).deleteHiddenUploadAction(idle, yes(MEDIA));
  assert.equal(r.ok, true, r.message ?? "");
  assert.deepEqual(w.log, [`remove media-private/${hidden(MEDIA)}`, "delete media_assets"]);
  assert.deepEqual(left(w), [own(VISIBLE), hidden(FOREIGN)].sort());
});

test("upload: someone else's, visible or unconfirmed media is refused and nothing is removed", async () => {
  const w = world(
    { "media-private": [own(VISIBLE), hidden(MEDIA), hidden(FOREIGN)] },
    { media_assets: [media(MEDIA), media(VISIBLE, OWNER, "approved"), media(FOREIGN, OTHER)] },
  );
  const a = await actions(w);
  for (const fd of [yes(FOREIGN), yes(VISIBLE), yes("x"), form({ media_id: MEDIA })]) {
    assert.equal((await a.deleteHiddenUploadAction(idle, fd)).ok, false);
  }
  assert.deepEqual(w.log, []);
});

test("upload: a record pointing outside the owner's folder is never acted on", async () => {
  for (const storage_path of [own(FOREIGN, OTHER), `${OWNER}/../${OTHER}/x.jpg`, hidden(FOREIGN)]) {
    const w = world(
      { "media-private": [own(FOREIGN, OTHER), hidden(FOREIGN), hidden(MEDIA)] },
      { media_assets: [media(MEDIA, OWNER, "removed", { storage_path })] },
    );
    assert.equal((await (await actions(w)).deleteHiddenUploadAction(idle, yes(MEDIA))).ok, false);
    assert.deepEqual(w.log, []);
  }
});

test("upload: a failed removal or listing keeps the record, and a retry finishes", async () => {
  for (const fault of ["failRemove", "failList"] as const) {
    const w = world({ "media-private": [hidden(MEDIA)] }, { media_assets: [media(MEDIA)] });
    w[fault] = true;
    const a = await actions(w);
    const failed = await a.deleteHiddenUploadAction(idle, yes(MEDIA));
    assert.equal(failed.ok, false);
    assert.match(failed.message ?? "", /stays listed/);
    assert.equal(w.tables.media_assets!.length, 1);
    w[fault] = false;
    assert.equal((await a.deleteHiddenUploadAction(idle, yes(MEDIA))).ok, true);
    assert.deepEqual(left(w), []);
    assert.equal(w.tables.media_assets!.length, 0);
  }
});

test("upload: a hide that moves the file during the deletion does not leave it behind", async () => {
  const w = world({ "media-private": [own(MEDIA)] }, { media_assets: [media(MEDIA)] });
  w.onList = () => {
    // The concurrent move lands just before the first listing is answered.
    if (w.objects["media-private"]!.delete(own(MEDIA))) w.objects["media-private"]!.add(hidden(MEDIA));
  };
  assert.equal((await (await actions(w)).deleteHiddenUploadAction(idle, yes(MEDIA))).ok, true);
  assert.deepEqual(left(w), []);
});

test("upload: a legacy public original and its revoked copy are removed, and only those", async () => {
  const path = own(MEDIA);
  const w = world(
    { "media-public": [`${path}.revoked-1`, own(VISIBLE)] },
    { media_assets: [media(MEDIA, OWNER, "removed", { storage_bucket: "media-public" })] },
  );
  assert.equal((await (await actions(w)).deleteHiddenUploadAction(idle, yes(MEDIA))).ok, true);
  assert.deepEqual(left(w), [own(VISIBLE)]);
});

test("upload: every revoked copy is removed, past the first listing page, and nothing that only looks alike", async () => {
  const path = own(MEDIA);
  const copies = Array.from({ length: 205 }, (_, i) => `${path}.revoked-${String(i).padStart(4, "0")}`);
  // These sort before the copies, so they fill whole pages that contain nothing to remove.
  const alike = Array.from({ length: 205 }, (_, i) => `${path}.a-${String(i).padStart(4, "0")}`);
  const w = world(
    { "media-public": [path, ...copies, ...alike] },
    { media_assets: [media(MEDIA, OWNER, "removed", { storage_bucket: "media-public" })] },
  );
  const r = await (await actions(w)).deleteHiddenUploadAction(idle, yes(MEDIA));
  assert.equal(r.ok, true, r.message ?? "");
  assert.deepEqual(left(w), alike);
});

const accountWorld = () =>
  world(
    {
      "media-private": [hidden(MEDIA), own(VISIBLE), hidden(FOREIGN), own(FOREIGN, OTHER)],
      "media-public": [`${own(VISIBLE)}.revoked-1`],
      avatars: [`${OWNER}/avatar.jpg`, `${OTHER}/avatar.jpg`],
    },
    { media_assets: [media(MEDIA), media(VISIBLE, OWNER, "approved"), media(FOREIGN, OTHER)] },
  );
const OTHER_FILES = [hidden(FOREIGN), own(FOREIGN, OTHER), `${OTHER}/avatar.jpg`].sort();
const confirm = form({ confirmation: "DELETE" });

test("account: the user goes first, then every stored file including hidden originals; others are untouched", async () => {
  const w = accountWorld();
  const r = await (await actions(w)).deleteAccountAction(null, confirm);
  assert.equal(r.ok, true, r.message ?? "");
  assert.equal(r.redirectTo, "/");
  assert.equal(w.log[0], "delete user");
  assert.ok(w.log.includes(`remove media-private/${hidden(MEDIA)}`));
  assert.ok(w.log.includes(`remove media-public/${own(VISIBLE)}.revoked-1`));
  assert.deepEqual(left(w), OTHER_FILES);
  assert.deepEqual([...w.users], [OTHER]);
});

test("account: hidden originals past the first page of media are removed too", async () => {
  const ids = Array.from({ length: 205 }, (_, i) => `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`);
  const w = world({ "media-private": ids.map(hidden) }, { media_assets: ids.map((id) => media(id)) });
  assert.equal((await (await actions(w)).deleteAccountAction(null, confirm)).ok, true);
  assert.deepEqual(left(w), []);
});

test("account: a deletion Auth refuses keeps every file, records nothing, and a retry finishes", async () => {
  for (const throws of [false, true]) {
    const w = accountWorld();
    const before = left(w);
    w.commitDeleteUser = false;
    w.deleteUserError = !throws;
    w.throwDeleteUser = throws;
    const a = await actions(w);
    const refused = await a.deleteAccountAction(null, confirm);
    assert.deepEqual({ ...refused }, { ok: false, message: "Your account was not deleted and no files were removed. Try again." });
    assert.deepEqual(w.log, ["delete user"], "no Storage removal was even attempted");
    assert.deepEqual(left(w), before);
    assert.deepEqual([...w.users], [OWNER, OTHER]);
    assert.deepEqual(records(w), []);
    assert.equal(w.signOuts, 0);
    // Nothing is listed, so a moderator cleanup removes nothing either.
    assert.equal((await (await cleanup(w)).finishAccountCleanupsAction()).message, "No cleanup is due.");
    assert.deepEqual(left(w), before);

    w.commitDeleteUser = true;
    w.deleteUserError = w.throwDeleteUser = false;
    assert.equal((await a.deleteAccountAction(null, confirm)).ok, true);
    assert.deepEqual(left(w), OTHER_FILES);
  }
});

test("account: a report filed after the check, which Auth refuses, costs no file", async () => {
  const w = accountWorld();
  const before = left(w);
  const real = w.admin.auth.admin.deleteUser;
  w.admin.auth.admin.deleteUser = async (id: string) => {
    w.tables.moderation_reports = [{ reporter_id: id }];
    w.commitDeleteUser = false;
    w.deleteUserError = true;
    return real(id);
  };
  const a = await actions(w);
  assert.match((await a.deleteAccountAction(null, confirm)).message ?? "", /was not deleted and no files were removed/);
  assert.deepEqual(left(w), before);
  assert.match((await a.deleteAccountAction(null, confirm)).message ?? "", /must be kept/);
  assert.deepEqual(left(w), before);
});

test("account: an unknown outcome removes nothing, and the record finishes it if the deletion did commit", async () => {
  for (const committed of [true, false]) {
    const w = accountWorld();
    const before = left(w);
    w.deleteUserError = true;
    w.commitDeleteUser = committed;
    w.onAccountRead = () => { throw new Error("synthetic 503"); };
    const r = await (await actions(w)).deleteAccountAction(null, confirm);
    assert.equal(r.ok, false);
    assert.match(r.message ?? "", /could not confirm whether your account was deleted\. No files were removed/);
    assert.deepEqual(left(w), before);
    w.onAccountRead = () => {};
    assert.equal((await (await cleanup(w)).finishAccountCleanupsAction()).ok, true);
    assert.deepEqual(left(w), committed ? OTHER_FILES : before);
  }
});

test("account: a partial Storage failure leaves only that location, and retries finish it without touching others", async () => {
  const failures: Array<[string, (bucket: string, path: string) => boolean, string[]]> = [
    ["hidden", (_b, p) => p.startsWith("hidden/"), [hidden(MEDIA)]],
    ["owner folder", (b, p) => b === "media-private" && p.startsWith(OWNER), [own(VISIBLE)]],
    ["avatars", (b) => b === "avatars", [`${OWNER}/avatar.jpg`]],
  ];
  for (const [name, fails, kept] of failures) {
    const w = accountWorld();
    w.failRemoveFor = fails;
    const r = await (await actions(w)).deleteAccountAction(null, confirm);
    assert.equal(r.ok, false, name);
    assert.equal(r.accountDeleted, true);
    assert.match(r.message ?? "", /is recorded for BeachHero moderators/);
    assert.deepEqual(left(w), [...OTHER_FILES, ...kept].sort(), name);
    const mod = await cleanup(w);
    assert.equal((await mod.finishAccountCleanupsAction()).ok, false, "still failing");
    assert.equal(due(w).length, 1, "stays due");
    w.failRemoveFor = () => false;
    for (let i = 0; i < 2; i += 1) {
      assert.equal((await mod.finishAccountCleanupsAction()).ok, true);
      age(w, 1); // a repeat inside the window
      assert.deepEqual(left(w), OTHER_FILES, name);
      assert.equal(w.tables.media_assets!.length, 1, "the other account's record stays");
    }
  }
});

test("cleanup: two deleted accounts are swept separately; one failing keeps only its own files listed", async () => {
  const THIRD = "00000000-0000-4000-8000-00000000000c";
  const w = accountWorld();
  w.users.add(THIRD);
  w.tables.media_assets!.push(media(LATE, THIRD));
  w.objects["media-private"]!.add(hidden(LATE)).add(own(LATE, THIRD));
  w.failRemove = true;
  for (const id of [OWNER, THIRD]) {
    assert.equal((await (await actions(w, id)).deleteAccountAction(null, confirm)).accountDeleted, true);
  }
  w.failRemove = false;
  w.failRemoveFor = (_b, p) => p.includes(LATE);
  const mod = await cleanup(w);
  assert.match((await mod.finishAccountCleanupsAction()).message ?? "", /1 of 2/);
  assert.deepEqual(left(w), [...OTHER_FILES, hidden(LATE), own(LATE, THIRD)].sort());
  w.failRemoveFor = () => false;
  assert.equal((await mod.finishAccountCleanupsAction()).ok, true);
  assert.deepEqual(left(w), OTHER_FILES);
});

test("cleanup: an id that another account's record uses now is left alone and stays listed", async () => {
  const w = accountWorld();
  w.failRemove = true;
  assert.equal((await (await actions(w)).deleteAccountAction(null, confirm)).accountDeleted, true);
  w.failRemove = false;
  // Media ids are chosen by the client, so a freed one can be used again.
  w.tables.media_assets!.push(media(MEDIA, OTHER));
  const mod = await cleanup(w);
  assert.equal((await mod.finishAccountCleanupsAction()).ok, false);
  assert.deepEqual(left(w), [...OTHER_FILES, hidden(MEDIA)].sort(), "everything else of the deleted account is gone");
  assert.equal(due(w).length, 1);
  // Unreadable media records prove nothing: nothing hidden is removed.
  w.tables.media_assets = w.tables.media_assets!.filter((r) => r.id !== MEDIA);
  w.failTable = "media_assets";
  assert.equal((await mod.finishAccountCleanupsAction()).ok, false);
  assert.ok(left(w).includes(hidden(MEDIA)));
  w.failTable = "";
  assert.equal((await mod.finishAccountCleanupsAction()).ok, true);
  assert.deepEqual(left(w), OTHER_FILES);
});

test("account: without confirmation, or when blocked or unreadable, nothing is removed", async () => {
  const before = left(accountWorld());
  const cases: Array<(w: ReturnType<typeof accountWorld>) => FormData> = [
    () => form({ confirmation: "delete" }),
    (w) => { w.tables.user_roles = [{ user_id: OWNER, role: "moderator" }]; return confirm; },
    (w) => { w.tables.moderation_actions = [{ moderator_id: OWNER }]; return confirm; },
    // Auth refuses to delete someone who filed a report: said before anything starts.
    (w) => { w.tables.moderation_reports = [{ reporter_id: OWNER }]; return confirm; },
    (w) => { w.failTable = "moderation_reports"; return confirm; },
    (w) => { w.failTable = "user_roles"; return confirm; },
    (w) => { w.failTable = "media_assets"; return confirm; },
    // Without the durable record a failed cleanup could not be finished later.
    (w) => { w.failTable = "account_storage_cleanups"; return confirm; },
  ];
  for (const setup of cases) {
    const w = accountWorld();
    const r = await (await actions(w)).deleteAccountAction(null, setup(w));
    assert.equal(r.ok, false);
    assert.deepEqual(left(w), before);
    assert.ok(w.users.has(OWNER));
    assert.deepEqual(w.log, []);
  }
});

test("account: a lost reply after the deletion committed is success; an uncommitted failure is not", async () => {
  for (const committed of [true, false]) {
    const w = accountWorld();
    w.deleteUserError = true;
    w.commitDeleteUser = committed;
    const r = await (await actions(w)).deleteAccountAction(null, confirm);
    assert.equal(r.ok, committed, r.message ?? "");
    assert.deepEqual(left(w), committed ? OTHER_FILES : left(accountWorld()));
  }
});

const LATE = "00000000-0000-4000-8000-0000000000d4";
const records = (w: ReturnType<typeof world>) => w.tables.account_storage_cleanups!;
/** Move every open record so that its deletion happened `hours` ago and its next check is due. */
function age(w: ReturnType<typeof world>, hours: number) {
  for (const r of records(w)) {
    r.deleted_at = new Date(Date.now() - hours * 3_600_000).toISOString();
    r.check_after = new Date(Date.now() - 1000).toISOString();
  }
}

test("account: media created and hidden after the first check is removed too", async () => {
  const w = accountWorld();
  w.beforeCascade = () => {
    // Uploaded in another tab, then hidden and moved, all after the ids were first read.
    w.tables.media_assets!.push(media(LATE));
    w.objects["media-private"]!.add(hidden(LATE));
  };
  const r = await (await actions(w)).deleteAccountAction(null, confirm);
  assert.equal(r.ok, true, r.message ?? "");
  assert.deepEqual(left(w), OTHER_FILES);
});

test("account: media hidden, and a file uploaded, during the final step are removed too", async () => {
  const w = accountWorld();
  w.beforeCascade = () => { w.objects["media-private"]!.add(hidden(VISIBLE)); };
  w.afterCascade = () => { w.objects["media-private"]!.add(own(LATE)); };
  assert.equal((await (await actions(w)).deleteAccountAction(null, confirm)).ok, true);
  assert.deepEqual(left(w), OTHER_FILES);
});

test("account: a failed final cleanup is not success, and a moderator retry finishes it", async () => {
  for (const fault of ["failRemove", "failList", "failTable"] as const) {
    const w = accountWorld();
    w.beforeCascade = () => {
      w.tables.media_assets!.push(media(LATE));
      w.objects["media-private"]!.add(hidden(LATE));
    };
    w.afterCascade = () => {
      if (fault === "failTable") w.failTable = "account_storage_cleanups";
      else w[fault] = true;
    };
    const r = await (await actions(w)).deleteAccountAction(null, confirm);
    assert.equal(r.ok, false, fault);
    assert.equal(r.accountDeleted, true);
    assert.equal(r.redirectTo, undefined);
    if (fault === "failTable") assert.doesNotMatch(r.message ?? "", /is recorded|moderators/, "no promise without the record");
    else assert.match(r.message ?? "", /could not confirm that the file cleanup finished\. It is recorded/);
    assert.equal(w.signOuts, 0, "the message is not lost to a signed-out page");
    assert.equal(w.users.has(OWNER), false);
    assert.ok(left(w).includes(hidden(LATE)), fault);

    // The retry runs in a later request, with nothing but the stored record.
    const mod = await cleanup(w);
    const still = await mod.finishAccountCleanupsAction();
    assert.equal(still.ok, false, fault);
    assert.equal(records(w).length, 1, "stays listed while Storage cannot confirm");
    w.failTable = "";
    w.failRemove = w.failList = false;
    const done = await mod.finishAccountCleanupsAction();
    assert.equal(done.ok, true, done.message ?? "");
    assert.deepEqual(left(w), OTHER_FILES, fault);
  }
});

test("account: a lost reply followed by a failed final cleanup is not success", async () => {
  const w = accountWorld();
  w.deleteUserError = true;
  w.afterCascade = () => { w.objects["media-private"]!.add(own(LATE)); w.failRemove = true; };
  const r = await (await actions(w)).deleteAccountAction(null, confirm);
  assert.equal(r.ok, false);
  assert.equal(r.accountDeleted, true);
  assert.equal(records(w).length, 1);
});

test("account: a deletion that wrote no cleanup record is not reported as clean", async () => {
  const w = accountWorld();
  w.afterCascade = () => { w.tables.account_storage_cleanups = []; };
  const r = await (await actions(w)).deleteAccountAction(null, confirm);
  assert.equal(r.ok, false);
  assert.equal(r.accountDeleted, true);
  assert.doesNotMatch(r.message ?? "", /is recorded|moderators/, "nobody has anything to follow up from");
  assert.deepEqual(left(w), OTHER_FILES, "but this request still removes what it knew about");
});

test("account: a 404 that does not say the user is missing is not proof of deletion", async () => {
  for (const missingUser of [{ status: 404 }, { status: 404, code: "not_found" }, { status: 500, code: "user_not_found" }]) {
    const w = accountWorld();
    w.missingUser = missingUser;
    w.deleteUserError = true;
    const r = await (await actions(w)).deleteAccountAction(null, confirm);
    assert.equal(r.ok, false);
    assert.equal(r.accountDeleted, undefined);
    assert.match(r.message ?? "", /could not confirm whether/);
    const before = left(accountWorld());
    assert.deepEqual(left(w), before, "nothing removed on that answer");
    // The moderator retry does not sweep on it either.
    assert.equal((await (await cleanup(w)).finishAccountCleanupsAction()).ok, false);
    assert.deepEqual(left(w), before);
    assert.equal(records(w).length, 1);
  }
});

test("cleanup: an upload that lands after the final sweep is caught by the later check, then the record closes", async () => {
  const w = accountWorld();
  assert.equal((await (await actions(w)).deleteAccountAction(null, confirm)).ok, true);
  assert.equal(records(w).length, 1, "kept open for the upload window");
  w.objects["media-private"]!.add(own(LATE));
  const mod = await cleanup(w);
  assert.equal((await mod.finishAccountCleanupsAction()).message, "No cleanup is due.");
  age(w, 23);
  assert.equal((await mod.finishAccountCleanupsAction()).ok, true);
  assert.deepEqual(left(w), OTHER_FILES);
  assert.equal(records(w).length, 1, "a sweep inside the window does not close the record");
  w.objects["media-private"]!.add(hidden(MEDIA));
  age(w, 25);
  assert.equal((await mod.finishAccountCleanupsAction()).ok, true);
  assert.deepEqual(left(w), OTHER_FILES);
  assert.deepEqual(records(w), [], "closed after a confirmed sweep past the window");
});

test("cleanup: only moderators can run it, and an existing account is never swept", async () => {
  const w = accountWorld();
  const past = new Date(Date.now() - 1000).toISOString();
  records(w).push({ user_id: OWNER, media_ids: [MEDIA], deleted_at: past, check_after: past });
  const before = left(w);
  await assert.rejects((await cleanup(w, [])).finishAccountCleanupsAction(), /NEXT_REDIRECT_OR_NOT_FOUND/);
  const r = await (await cleanup(w)).finishAccountCleanupsAction();
  assert.equal(r.ok, false);
  assert.deepEqual(left(w), before);
  assert.equal(records(w).length, 1);
});

test("cleanup: one account that cannot be confirmed does not stop the others", async () => {
  const w = world({ "media-private": [hidden(MEDIA)] });
  w.users.delete(OWNER);
  const past = new Date(Date.now() - 1000).toISOString();
  records(w).push(
    { user_id: OTHER, media_ids: [], deleted_at: past, check_after: past },
    { user_id: OWNER, media_ids: [MEDIA], deleted_at: past, check_after: past },
  );
  const r = await (await cleanup(w)).finishAccountCleanupsAction();
  assert.equal(r.ok, false);
  assert.match(r.message ?? "", /1 of 2/);
  assert.deepEqual(left(w), []);
});

test("cleanup: a record that could not be moved on is not reported as finished", async () => {
  for (const hours of [0, 25]) {
    const w = accountWorld();
    assert.equal((await (await actions(w)).deleteAccountAction(null, confirm)).ok, true);
    age(w, hours);
    w.failWrite = "account_storage_cleanups";
    const mod = await cleanup(w);
    assert.equal((await mod.finishAccountCleanupsAction()).ok, false, `${hours}h`);
    assert.equal(records(w).length, 1);
    w.failWrite = "";
    assert.equal((await mod.finishAccountCleanupsAction()).ok, true, `${hours}h`);
    assert.equal(records(w).length, hours > 24 ? 0 : 1);
  }
});

const LAST = "ffffffff-0000-4000-8000-00000000000f";
/** `n` due records, older than LAST's, whose cleanup can never be confirmed. */
function stuck(w: ReturnType<typeof world>, n: number) {
  const at = (ms: number) => new Date(Date.now() - ms).toISOString();
  for (let i = 0; i < n; i += 1) {
    const user_id = `00000000-0000-4000-a000-${String(i).padStart(12, "0")}`;
    w.users.add(user_id); // the account still exists
    records(w).push({ user_id, media_ids: [], deleted_at: at(60_000), check_after: at(60_000) });
  }
  records(w).push({ user_id: LAST, media_ids: [MEDIA], deleted_at: at(5_000), check_after: at(5_000) });
}
const due = (w: ReturnType<typeof world>) => records(w).filter((r) => String(r.check_after) <= new Date().toISOString());

test("cleanup: any number of failing records does not starve a newer one, even when they cannot be updated", async () => {
  for (const n of [25, 1000, 1250]) {
    for (const unwritable of [false, true]) {
      const w = world({ "media-private": [hidden(MEDIA)] });
      // Last in id order as well as newest, so no page can reach it by luck.
      stuck(w, n);
      if (unwritable) w.failWriteFor = (r) => r.user_id !== LAST;
      const r = await (await cleanup(w)).finishAccountCleanupsAction();
      assert.equal(r.ok, false);
      assert.match(r.message ?? "", new RegExp(`${n} of ${n + 1} `));
      assert.deepEqual(left(w), [], "the newer record is reached in the same run");
      assert.equal(due(w).length, n, "failed records stay due");
    }
  }
});

test("cleanup: when a later page of the list cannot be read, nothing is changed", async () => {
  const w = world({ "media-private": [hidden(MEDIA)] });
  stuck(w, 1000);
  let reads = 0;
  w.onQuery = (name) => {
    if (name !== "account_storage_cleanups") return;
    reads += 1;
    if (reads > 1) w.failTable = name;
  };
  const r = await (await cleanup(w)).finishAccountCleanupsAction();
  assert.equal(r.ok, false);
  assert.match(r.message ?? "", /Could not read the cleanup list\. Nothing was changed/);
  assert.deepEqual(left(w), [hidden(MEDIA)]);
});

test("cleanup: a run that is cut short every time still reaches every record", async () => {
  const w = world({ "media-private": [hidden(MEDIA)] });
  stuck(w, 5);
  w.failWriteFor = (r) => r.user_id !== LAST;
  let runs = 0;
  // Each request dies after one attempt; 200 misses in a row is (5/6)^200.
  for (; runs < 200 && left(w).length > 0; runs += 1) {
    let attempts = 0;
    w.onAccountRead = () => {
      attempts += 1;
      if (attempts > 1) return new Promise(() => {}); // the request never gets further
    };
    const run = (await cleanup(w)).finishAccountCleanupsAction();
    await Promise.race([run, new Promise((r) => setTimeout(r, 5))]);
  }
  assert.deepEqual(left(w), [], `reached after ${runs} runs`);
});

test("cleanup: success is not claimed for a record that fell due during the run", async () => {
  const w = world({ "media-private": [hidden(MEDIA)] });
  w.users.delete(OWNER);
  stuck(w, 0);
  w.onAccountRead = () => {
    w.onAccountRead = () => {};
    const past = new Date(Date.now() - 1000).toISOString();
    records(w).push({ user_id: OWNER, media_ids: [], deleted_at: past, check_after: past });
  };
  const mod = await cleanup(w);
  assert.match((await mod.finishAccountCleanupsAction()).message ?? "", /Confirmed for 1 .*run it again/);
  assert.equal((await mod.finishAccountCleanupsAction()).message, "Files of deleted accounts are confirmed removed.");
});
