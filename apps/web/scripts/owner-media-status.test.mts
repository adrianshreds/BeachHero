/**
 * HERO-45 owner media status reconciliation (read-only foundation).
 *
 * Executes the production server action `getOwnerMediaStatusAction` and its
 * helper in a vm with only `@/lib/supabase/server` stubbed. The stub records
 * every query so the owner predicate, column list and absence of writes are
 * asserted on the real call path. No DB/Auth/Storage runtime is used: RLS
 * itself is NOT exercised here and remains a separate runtime gate.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.join(here, "../src");
const ACTION = "app/actions/owner-media-status.ts";
const HELPER = "lib/media/owner-media-status.ts";

const OWNER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MEDIA_ID = "11111111-1111-4111-8111-111111111111";

type Err = { code?: string; message?: string; status?: number; name?: string } | null;
type Res = { data: unknown; error: Err } | Error;

/** A response, or a function read at call time so tests can mutate "world" state between reads. */
type Source = Res | (() => Res);

type Scenario = {
  user?: { id: string; is_anonymous?: boolean } | null;
  authError?: Err;
  authThrows?: boolean;
  createThrows?: boolean;
  media?: Source;
  receipt?: Source;
  eligible?: Source;
  /** Simulated concurrent writers, run right after the action issues that read. */
  afterMedia?: () => void;
  afterReceipt?: () => void;
};

type Call = { kind: string; table?: string; args: unknown[] };

function fakeSupabase(s: Scenario) {
  const calls: Call[] = [];
  const settle = (source: Source | undefined, after?: () => void) => {
    const r = typeof source === "function" ? source() : source;
    after?.();
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(r ?? { data: null, error: null });
  };
  const chain = (table: string) => {
    const builder: Record<string, unknown> = {};
    for (const op of ["select", "eq", "insert", "update", "delete", "upsert"]) {
      builder[op] = (...args: unknown[]) => {
        calls.push({ kind: op, table, args });
        return builder;
      };
    }
    builder.maybeSingle = () => {
      calls.push({ kind: "maybeSingle", table, args: [] });
      if (table === "media_assets") return settle(s.media, s.afterMedia);
      if (table === "owner_media_publications") return settle(s.receipt, s.afterReceipt);
      return settle(undefined);
    };
    return builder;
  };
  const client = {
    auth: {
      getUser: async () => {
        calls.push({ kind: "getUser", args: [] });
        if (s.authThrows) throw new Error("network down");
        return { data: { user: s.user ?? null }, error: s.authError ?? null };
      },
    },
    from: (table: string) => {
      calls.push({ kind: "from", table, args: [] });
      return chain(table);
    },
    rpc: (name: string, args: unknown) => {
      calls.push({ kind: "rpc", args: [name, args] });
      return settle(s.eligible);
    },
  };
  return { calls, client };
}

async function loadAction(s: Scenario) {
  const supabase = fakeSupabase(s);
  const mocks: Record<string, Record<string, unknown>> = {
    "@/lib/supabase/server": {
      createClient: async () => {
        if (s.createThrows) throw new Error("cookies unavailable");
        return supabase.client;
      },
    },
  };
  const context = vm.createContext({ console });
  const cache = new Map<string, vm.SourceTextModule>();
  const load = async (file: string) => {
    const hit = cache.get(file);
    if (hit) return hit;
    const mod = new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(file, "utf8")), {
      context,
      identifier: file,
    });
    cache.set(file, mod);
    return mod;
  };
  const link = async (specifier: string, ref: vm.Module): Promise<vm.Module> => {
    const mocked = mocks[specifier];
    if (mocked) {
      return new vm.SyntheticModule(Object.keys(mocked), function () {
        for (const [k, v] of Object.entries(mocked)) this.setExport(k, v);
      }, { context });
    }
    let file: string | null = null;
    if (specifier.startsWith("@/")) file = path.join(srcRoot, specifier.slice(2));
    else if (specifier.startsWith(".")) file = path.resolve(path.dirname(ref.identifier), specifier);
    if (!file) throw new Error(`Unexpected import ${specifier}`);
    return load(file.endsWith(".ts") ? file : `${file}.ts`);
  };
  const root = await load(path.join(srcRoot, ACTION));
  await root.link(link);
  await root.evaluate();
  const ns = root.namespace as { getOwnerMediaStatusAction: (id: unknown) => Promise<unknown> };
  return { action: ns.getOwnerMediaStatusAction, calls: supabase.calls };
}

const signedIn = { user: { id: OWNER } };
const ownRow = (status: string) => ({ data: { id: MEDIA_ID, photographer_id: OWNER, status }, error: null });
const ok = (data: unknown) => ({ data, error: null });
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

async function run(s: Scenario, ...ids: unknown[]) {
  // Rest args so an explicit `undefined` id is passed through, not defaulted.
  const { action, calls } = await loadAction(s);
  return { result: plain(await action(ids.length ? ids[0] : MEDIA_ID)), calls };
}

describe("owner media status action — confirmed states", () => {
  for (const status of ["uploading", "processing", "ready", "removed"]) {
    it(`reports confirmed upload state ${status}`, async () => {
      const { result } = await run({ ...signedIn, media: ownRow(status), receipt: ok(null), eligible: ok(false) });
      assert.deepEqual(result, {
        kind: "confirmed",
        mediaId: MEDIA_ID,
        upload: status,
        publication: { state: "not_public", receipt: "none" },
        consistency: "non_atomic",
      });
    });
  }

  it("reports public only when the eligibility RPC returns true, with a live receipt", async () => {
    const { result } = await run({
      ...signedIn,
      media: ownRow("ready"),
      receipt: ok({ published_at: "2026-11-13T00:00:00Z", withdrawn_at: null, blocked: false }),
      eligible: ok(true),
    });
    assert.deepEqual(result.publication, { state: "public", receipt: "live" });
  });

  it("reports legacy moderator publication as public even without an owner receipt", async () => {
    const { result } = await run({ ...signedIn, media: ownRow("ready"), receipt: ok(null), eligible: ok(true) });
    assert.deepEqual(result.publication, { state: "public", receipt: "none" });
  });

  it("classifies withdrawn and blocked receipts", async () => {
    const withdrawn = await run({
      ...signedIn,
      media: ownRow("ready"),
      receipt: ok({ published_at: "2026-11-13T00:00:00Z", withdrawn_at: "2026-11-13T01:00:00Z", blocked: false }),
      eligible: ok(false),
    });
    assert.deepEqual(withdrawn.result.publication, { state: "not_public", receipt: "withdrawn" });
    const blocked = await run({
      ...signedIn,
      media: ownRow("removed"),
      receipt: ok({ published_at: null, withdrawn_at: "2026-11-13T01:00:00Z", blocked: true }),
      eligible: ok(false),
    });
    assert.deepEqual(blocked.result.publication, { state: "not_public", receipt: "blocked" });
  });

  it("does not infer publication from a live receipt when eligibility is false", async () => {
    const { result } = await run({
      ...signedIn,
      media: ownRow("ready"),
      receipt: ok({ published_at: "2026-11-13T00:00:00Z", withdrawn_at: null, blocked: false }),
      eligible: ok(false),
    });
    assert.deepEqual(result.publication, { state: "not_public", receipt: "live" });
  });
});

describe("owner media status action — never treats absence or errors as private", () => {
  it("eligibility RPC error yields unknown publication, not private", async () => {
    const { result } = await run({
      ...signedIn,
      media: ownRow("ready"),
      receipt: ok(null),
      eligible: { data: null, error: { code: "08006", message: "connection failure" } },
    });
    assert.equal(result.kind, "confirmed");
    assert.deepEqual(result.publication, { state: "unknown", receipt: "none" });
  });

  it("eligibility RPC throw or non-boolean yields unknown publication", async () => {
    const thrown = await run({ ...signedIn, media: ownRow("ready"), receipt: ok(null), eligible: new Error("fetch failed") });
    assert.deepEqual(thrown.result.publication, { state: "unknown", receipt: "none" });
    const odd = await run({ ...signedIn, media: ownRow("ready"), receipt: ok(null), eligible: ok("true") });
    assert.deepEqual(odd.result.publication, { state: "unknown", receipt: "none" });
  });

  it("receipt query error or throw yields receipt unknown (not none)", async () => {
    const errored = await run({
      ...signedIn,
      media: ownRow("ready"),
      receipt: { data: null, error: { message: "timeout" } },
      eligible: ok(false),
    });
    assert.deepEqual(errored.result.publication, { state: "not_public", receipt: "unknown" });
    const thrown = await run({ ...signedIn, media: ownRow("ready"), receipt: new Error("fetch failed"), eligible: ok(true) });
    assert.deepEqual(thrown.result.publication, { state: "public", receipt: "unknown" });
  });

  it("malformed receipt row yields receipt unknown", async () => {
    const { result } = await run({
      ...signedIn,
      media: ownRow("ready"),
      receipt: ok({ published_at: null, withdrawn_at: null, blocked: false }),
      eligible: ok(false),
    });
    assert.deepEqual(result.publication, { state: "not_public", receipt: "unknown" });
  });
});

describe("owner media status action — missing / denied / unknown", () => {
  it("rejects non-UUID input before any client or auth call", async () => {
    for (const bad of ["", "not-a-uuid", `${MEDIA_ID}x`, "11111111-1111-4111-8111-11111111111g", 42, null, undefined]) {
      const { result, calls } = await run({ ...signedIn }, bad);
      assert.deepEqual(result, { kind: "invalid_id" }, String(bad));
      assert.equal(calls.length, 0);
    }
  });

  it("signed-out and anonymous callers are denied without touching media", async () => {
    for (const s of [
      { user: null },
      { user: null, authError: { name: "AuthSessionMissingError", message: "Auth session missing!" } },
      { user: null, authError: { status: 401, message: "invalid JWT" } },
      { user: { id: OWNER, is_anonymous: true } },
    ] satisfies Scenario[]) {
      const { result, calls } = await run(s);
      assert.deepEqual(result, { kind: "denied" });
      assert.equal(calls.some((c) => c.kind === "from" || c.kind === "rpc"), false);
    }
  });

  it("auth transport failures are unknown, not denied", async () => {
    for (const s of [
      { authThrows: true },
      { user: null, authError: { status: 500, name: "AuthRetryableFetchError", message: "fetch failed" } },
      { createThrows: true },
    ] satisfies Scenario[]) {
      const { result } = await run(s);
      assert.deepEqual(result, { kind: "unknown", stage: "auth" });
    }
  });

  it("no owner-visible row is not_found and stops before publication queries", async () => {
    const { result, calls } = await run({ ...signedIn, media: ok(null) });
    assert.deepEqual(result, { kind: "not_found" });
    assert.equal(calls.some((c) => c.table === "owner_media_publications" || c.kind === "rpc"), false);
  });

  it("permission error is denied; other media errors and throws are unknown", async () => {
    const denied = await run({ ...signedIn, media: { data: null, error: { code: "42501", message: "permission denied" } } });
    assert.deepEqual(denied.result, { kind: "denied" });
    const transport = await run({ ...signedIn, media: { data: null, error: { code: "", message: "fetch failed" } } });
    assert.deepEqual(transport.result, { kind: "unknown", stage: "media" });
    const thrown = await run({ ...signedIn, media: new Error("socket hang up") });
    assert.deepEqual(thrown.result, { kind: "unknown", stage: "media" });
  });

  it("a row for another owner or an unexpected status is never confirmed", async () => {
    const foreign = await run({
      ...signedIn,
      media: ok({ id: MEDIA_ID, photographer_id: OTHER, status: "ready" }),
      eligible: ok(true),
    });
    assert.deepEqual(foreign.result, { kind: "unknown", stage: "media" });
    const odd = await run({ ...signedIn, media: ownRow("published"), eligible: ok(true) });
    assert.deepEqual(odd.result, { kind: "unknown", stage: "media" });
    const wrongId = await run({
      ...signedIn,
      media: ok({ id: OTHER, photographer_id: OWNER, status: "ready" }),
    });
    assert.deepEqual(wrongId.result, { kind: "unknown", stage: "media" });
  });
});

describe("owner media status action — non-atomic observations under interleaving", () => {
  // A mutable "world" the stub reads at call time; hooks simulate other
  // writers (finalize RPC, publish RPC, takedown trigger) between the action's
  // separate reads. The action must report what each read saw, not repair it.
  const LIVE = { published_at: "2026-11-13T00:00:00Z", withdrawn_at: null, blocked: false };
  const BLOCKED = { published_at: "2026-11-13T00:00:00Z", withdrawn_at: "2026-11-13T00:05:00Z", blocked: true };

  function world(initial: { status: string; receipt: unknown; eligible: boolean }) {
    const w = { ...initial };
    return {
      w,
      sources: {
        media: () => ownRow(w.status),
        receipt: () => ok(w.receipt),
        eligible: () => ok(w.eligible),
      },
    };
  }

  function assertReadOnlySingleRead(calls: Call[]) {
    assert.equal(calls.filter((c) => c.kind === "maybeSingle" && c.table === "media_assets").length, 1);
    assert.equal(calls.filter((c) => c.kind === "maybeSingle" && c.table === "owner_media_publications").length, 1);
    assert.deepEqual(plain(calls.filter((c) => c.kind === "rpc").map((c) => (c.args as unknown[])[0])), ["public_media_eligible"]);
    assert.equal(calls.some((c) => ["insert", "update", "delete", "upsert"].includes(c.kind)), false);
  }

  it("finalize + publish landing after the media read yields uploading alongside public", async () => {
    const { w, sources } = world({ status: "uploading", receipt: null, eligible: false });
    const { result, calls } = await run({
      ...signedIn,
      ...sources,
      afterMedia: () => Object.assign(w, { status: "ready", receipt: LIVE, eligible: true }),
    });
    assert.deepEqual(result, {
      kind: "confirmed",
      mediaId: MEDIA_ID,
      upload: "uploading",
      publication: { state: "public", receipt: "live" },
      consistency: "non_atomic",
    });
    assertReadOnlySingleRead(calls);
  });

  it("publication landing between receipt and eligibility reads yields receipt none alongside public", async () => {
    const { w, sources } = world({ status: "ready", receipt: null, eligible: false });
    const { result, calls } = await run({
      ...signedIn,
      ...sources,
      afterReceipt: () => Object.assign(w, { receipt: LIVE, eligible: true }),
    });
    assert.deepEqual(result.publication, { state: "public", receipt: "none" });
    assert.equal(result.upload, "ready");
    assert.equal(result.consistency, "non_atomic");
    assertReadOnlySingleRead(calls);
  });

  it("takedown landing after the media read yields ready alongside a blocked, non-public publication", async () => {
    const { w, sources } = world({ status: "ready", receipt: LIVE, eligible: true });
    const { result, calls } = await run({
      ...signedIn,
      ...sources,
      afterMedia: () => Object.assign(w, { status: "removed", receipt: BLOCKED, eligible: false }),
    });
    assert.equal(result.upload, "ready");
    assert.deepEqual(result.publication, { state: "not_public", receipt: "blocked" });
    assert.equal(result.consistency, "non_atomic");
    assertReadOnlySingleRead(calls);
  });

  it("takedown landing between receipt and eligibility reads yields a live receipt alongside not_public", async () => {
    const { w, sources } = world({ status: "ready", receipt: LIVE, eligible: true });
    const { result, calls } = await run({
      ...signedIn,
      ...sources,
      afterReceipt: () => Object.assign(w, { status: "removed", receipt: BLOCKED, eligible: false }),
    });
    assert.equal(result.upload, "ready");
    assert.deepEqual(result.publication, { state: "not_public", receipt: "live" });
    assertReadOnlySingleRead(calls);
  });

  it("issues the owner media read before any publication read", async () => {
    const { calls } = await run({ ...signedIn, media: ownRow("ready"), receipt: ok(null), eligible: ok(false) });
    const order = calls
      .filter((c) => c.kind === "maybeSingle" || c.kind === "rpc")
      .map((c) => (c.kind === "rpc" ? "rpc" : c.table));
    assert.deepEqual(order, ["media_assets", "owner_media_publications", "rpc"]);
  });

  it("types and docs declare the result non-atomic with no completion guarantee", () => {
    const helper = readFileSync(path.join(srcRoot, HELPER), "utf8");
    assert.match(helper, /consistency: "non_atomic"/);
    assert.match(helper, /not atomic/i);
    assert.match(helper, /not .*finali[sz]/i);
  });
});

describe("owner media status action — query shape (read-only, owner-scoped, no paths)", () => {
  it("scopes media by id AND caller as owner, reads no storage columns and writes nothing", async () => {
    const { calls } = await run({ ...signedIn, media: ownRow("ready"), receipt: ok(null), eligible: ok(false) });
    const mediaEqs = calls.filter((c) => c.table === "media_assets" && c.kind === "eq").map((c) => c.args);
    assert.deepEqual(mediaEqs, [["id", MEDIA_ID], ["photographer_id", OWNER]]);
    const selects = calls.filter((c) => c.kind === "select").map((c) => String(c.args[0]));
    assert.ok(selects.length === 2);
    for (const cols of selects) assert.doesNotMatch(cols, /storage|path|bucket|object_id|\*/);
    const receiptEqs = calls.filter((c) => c.table === "owner_media_publications" && c.kind === "eq").map((c) => c.args);
    assert.deepEqual(receiptEqs, [["media_id", MEDIA_ID]]);
    const rpcs = calls.filter((c) => c.kind === "rpc").map((c) => c.args);
    assert.deepEqual(plain(rpcs), [["public_media_eligible", { p_media_id: MEDIA_ID }]]);
    assert.equal(calls.some((c) => ["insert", "update", "delete", "upsert"].includes(c.kind)), false);
    const tables = new Set(calls.filter((c) => c.kind === "from").map((c) => c.table));
    assert.deepEqual([...tables].sort(), ["media_assets", "owner_media_publications"]);
  });

  it("result never carries storage path, bucket or object identifiers", async () => {
    const { result } = await run({
      ...signedIn,
      media: ok({
        id: MEDIA_ID,
        photographer_id: OWNER,
        status: "ready",
        storage_path: `${OWNER}/${MEDIA_ID}.jpg`,
        storage_bucket: "media-private",
      }),
      receipt: ok({ published_at: "2026-11-13T00:00:00Z", withdrawn_at: null, blocked: false, object_id: OTHER }),
      eligible: ok(true),
    });
    const text = JSON.stringify(result);
    assert.doesNotMatch(text, /media-private|storage|\.jpg|object_id/);
    assert.equal(text.includes(OTHER), false);
    assert.equal(text.includes(OWNER), false);
  });

  it("action module is a server action and uses only the cookie-bound client (no service role)", () => {
    const action = readFileSync(path.join(srcRoot, ACTION), "utf8");
    const helper = readFileSync(path.join(srcRoot, HELPER), "utf8");
    assert.match(action, /^"use server";/);
    for (const source of [action, helper]) {
      assert.doesNotMatch(source, /supabase\/admin|service_role|SERVICE_ROLE|createAdminClient/);
      assert.doesNotMatch(source, /finalize_media_upload|publish_owned_media|withdraw_owned_media_publication|revalidatePath/);
    }
  });
});
