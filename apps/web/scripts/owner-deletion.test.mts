/**
 * TES-3 offline: an owner's deletion of a hidden upload, or of their account,
 * removes the hidden original from Storage before the record, and keeps the
 * record whenever Storage cannot confirm. Real action and library modules with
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
type State = { ok: boolean; message: string | null; redirectTo?: string };
type Actions = {
  deleteHiddenUploadAction(prev: State, fd: FormData): Promise<State>;
  deleteAccountAction(prev: State | null, fd: FormData): Promise<State>;
};

function world(objects: Record<string, string[]>, tables: Record<string, Array<Record<string, unknown>>> = {}) {
  const w = {
    objects: Object.fromEntries(["media-private", "media-public", "avatars"].map((b) => [b, new Set(objects[b] ?? [])])),
    tables: { media_assets: [] as Row[], user_roles: [], ...tables } as Record<string, Array<Record<string, unknown>>>,
    users: new Set([OWNER, OTHER]),
    log: [] as string[],
    onList: (_folder: string) => {},
    failRemove: false,
    failList: false,
    failTable: "",
    deleteUserError: false,
    commitDeleteUser: true,
  };
  const query = (name: string) => {
    const filters: Array<(r: Record<string, unknown>) => boolean> = [];
    let del = false;
    let max = Infinity;
    const run = () => {
      if (w.failTable === name) return { data: null, error: { message: "synthetic" } };
      const all = w.tables[name] ?? [];
      const hit = all.filter((r) => filters.every((f) => f(r))).sort((a, b) => String(a.id).localeCompare(String(b.id)));
      if (del) {
        w.log.push(`delete ${name}`);
        w.tables[name] = all.filter((r) => !hit.includes(r));
      }
      return { data: hit.slice(0, max), error: null };
    };
    const q = {
      select: () => q,
      delete: () => { del = true; return q; },
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return q; },
      neq: (k: string, v: unknown) => { filters.push((r) => r[k] !== v); return q; },
      gt: (k: string, v: string) => { filters.push((r) => String(r[k]) > v); return q; },
      order: () => q,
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
            w.users.delete(id);
            w.tables.media_assets = w.tables.media_assets!.filter((r) => r.photographer_id !== id);
          }
          return { error: w.deleteUserError ? { message: "synthetic", status: 500 } : null };
        },
        async getUserById(id: string) {
          return w.users.has(id) ? { data: {}, error: null } : { data: null, error: { status: 404 } };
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
    client: { auth: { signOut: async () => ({ error: null }) } },
    admin: w.admin,
    userId,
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

test("account: every stored file including hidden originals goes before the user; others are untouched", async () => {
  const w = accountWorld();
  const r = await (await actions(w)).deleteAccountAction(null, confirm);
  assert.equal(r.ok, true, r.message ?? "");
  assert.equal(r.redirectTo, "/");
  assert.ok(w.log.indexOf(`remove media-private/${hidden(MEDIA)}`) < w.log.indexOf("delete user"));
  assert.deepEqual(left(w), OTHER_FILES);
  assert.deepEqual([...w.users], [OTHER]);
});

test("account: hidden originals past the first page of media are removed too", async () => {
  const ids = Array.from({ length: 205 }, (_, i) => `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`);
  const w = world({ "media-private": ids.map(hidden) }, { media_assets: ids.map((id) => media(id)) });
  assert.equal((await (await actions(w)).deleteAccountAction(null, confirm)).ok, true);
  assert.deepEqual(left(w), []);
});

test("account: Storage failure keeps the account, and a retry finishes", async () => {
  for (const fault of ["failRemove", "failList"] as const) {
    const w = accountWorld();
    w[fault] = true;
    const a = await actions(w);
    const failed = await a.deleteAccountAction(null, confirm);
    assert.equal(failed.ok, false);
    assert.match(failed.message ?? "", /account was kept/);
    assert.ok(w.users.has(OWNER));
    w[fault] = false;
    assert.equal((await a.deleteAccountAction(null, confirm)).ok, true);
    assert.deepEqual(left(w), OTHER_FILES);
  }
});

test("account: without confirmation, or when blocked or unreadable, nothing is removed", async () => {
  const before = left(accountWorld());
  const cases: Array<(w: ReturnType<typeof accountWorld>) => FormData> = [
    () => form({ confirmation: "delete" }),
    (w) => { w.tables.user_roles = [{ user_id: OWNER, role: "moderator" }]; return confirm; },
    (w) => { w.tables.moderation_actions = [{ moderator_id: OWNER }]; return confirm; },
    (w) => { w.failTable = "user_roles"; return confirm; },
    (w) => { w.failTable = "media_assets"; return confirm; },
  ];
  for (const setup of cases) {
    const w = accountWorld();
    const r = await (await actions(w)).deleteAccountAction(null, setup(w));
    assert.equal(r.ok, false);
    assert.deepEqual(left(w), before);
    assert.ok(w.users.has(OWNER));
  }
});

test("account: a lost reply after the deletion committed is success; an uncommitted failure is not", async () => {
  for (const committed of [true, false]) {
    const w = accountWorld();
    w.deleteUserError = true;
    w.commitDeleteUser = committed;
    const r = await (await actions(w)).deleteAccountAction(null, confirm);
    assert.equal(r.ok, committed, r.message ?? "");
    assert.deepEqual(left(w), OTHER_FILES);
  }
});
