/**
 * HERO-45 explicit "Check status" for unresolved uploads (observational UI).
 *
 * Executes the production helper, the production `UploadStatusCheck`
 * component and the production single/bulk upload components in a vm with
 * deterministic hook state, and the production `getOwnerMediaStatusAction`
 * with only `@/lib/supabase/server` stubbed. Source tests, not runtime proof:
 * no browser, hydration, Next server-action transport, DB/Auth/RLS or Storage.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = fileURLToPath(new URL("../src/", import.meta.url));
const settle = () => new Promise((r) => setImmediate(r));
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const OWNER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- vm-loaded modules and synthetic JSX trees are untyped
type AnyRec = Record<string, any>;
type Node = AnyRec;
type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const confirmed = (mediaId: string, upload: string, state: string, receipt: string) => ({
  kind: "confirmed", mediaId, upload, publication: { state, receipt }, consistency: "non_atomic",
});

/** Verdict words an observation must never use as a conclusion. */
const VERDICT = /\bcompleted\b|\bfinalized\b(?! when)|(?<!does not mean (it|the file) )\bis private\b|\bkept private\b|\bpublished\b|\bsucceeded\b|\bresolved\b/i;

function compile(filename: string) {
  return ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText;
}

type Harness = { hooks: AnyRec; overrides: Record<string, unknown> };
function loader({ hooks, overrides }: Harness) {
  const cache = new Map<string, AnyRec>();
  function load(filename: string): AnyRec {
    if (cache.has(filename)) return cache.get(filename)!;
    const exports: AnyRec = {}; cache.set(filename, exports);
    vm.runInNewContext(compile(filename), {
      exports, console, crypto, Intl, Date, Promise, setTimeout,
      navigator: { onLine: true }, window: new EventTarget(),
      FormData: class { values: AnyRec; constructor(f: AnyRec) { this.values = f.values; } get(k: string) { return this.values[k] ?? null; } },
      require(imported: string) {
        if (imported in overrides) return overrides[imported];
        if (imported === "react") return hooks;
        if (imported === "react/jsx-runtime") return { jsx: (type: unknown, props: unknown) => ({ type, props }), jsxs: (type: unknown, props: unknown) => ({ type, props }), Fragment: "fragment" };
        const base = imported.startsWith("@/") ? resolve(root, imported.slice(2)) : resolve(dirname(filename), imported);
        const target = [base, base + ".ts", base + ".tsx"].find((f) => existsSync(f));
        assert.ok(target, `unexpected dependency ${imported}`);
        return load(target);
      },
    }, { filename });
    return exports;
  }
  return load;
}

function helper() {
  return loader({ hooks: {}, overrides: {} })(resolve(root, "lib/media/upload-status-check.ts"));
}

// ---------------------------------------------------------------- helper

test("helper: duplicate request for the same id is refused while in flight", async () => {
  const { createUploadStatusChecker } = helper();
  const d = deferred<unknown>(); let calls = 0;
  const c = createUploadStatusChecker(() => { calls++; return d.promise; });
  assert.equal(c.request(A), "started");
  assert.equal(c.request(A), "busy");
  assert.equal(calls, 1);
  d.resolve({ kind: "not_found" }); await settle();
  assert.equal(c.getSnapshot()[A].checking, false);
  assert.equal(c.request(A), "started"); assert.equal(calls, 2);
});

test("helper: a late reply for an invalidated/earlier request cannot replace the newer one", async () => {
  const { createUploadStatusChecker } = helper();
  const pending: Deferred<unknown>[] = [];
  const c = createUploadStatusChecker(() => { const d = deferred<unknown>(); pending.push(d); return d.promise; }, () => 1000);
  c.request(A);              // request #1 for A
  c.invalidate(A);           // e.g. a retry started
  assert.equal(c.getSnapshot()[A], undefined);
  c.request(A);              // request #2 for A
  pending[1].resolve(confirmed(A, "processing", "unknown", "none")); await settle();
  pending[0].resolve(confirmed(A, "uploading", "public", "live")); await settle();
  const last = c.getSnapshot()[A].last;
  assert.equal(last.result.upload, "processing", "late reply #1 must be ignored");
});

test("helper: a reply naming another media id is discarded, and ids never cross", async () => {
  const { createUploadStatusChecker } = helper();
  const ds: Record<string, Deferred<unknown>> = {};
  const c = createUploadStatusChecker((id: string) => (ds[id] = deferred<unknown>()).promise);
  c.request(A); c.request(B);
  ds[B].resolve(confirmed(B, "ready", "not_public", "none")); await settle();
  assert.equal(c.getSnapshot()[A].checking, true, "B's reply must not settle A");
  ds[A].resolve(confirmed(B, "ready", "public", "live")); await settle();
  assert.equal(c.getSnapshot()[A].last.kind, "mismatch");
  assert.equal(c.getSnapshot()[B].last.result.mediaId, B);
});

test("helper: transport failure, thrown check and every non-confirmed kind stay distinct and never say private", async () => {
  const { createUploadStatusChecker, describeStatusObservation } = helper();
  const reject = createUploadStatusChecker(() => Promise.reject(new Error("fetch failed")));
  reject.request(A); await settle();
  assert.equal(reject.getSnapshot()[A].last.kind, "transport");
  const thrown = createUploadStatusChecker(() => { throw new Error("sync"); });
  assert.equal(thrown.request(A), "started"); await settle();
  assert.equal(thrown.getSnapshot()[A].last.kind, "transport");

  const texts = new Map<string, string>();
  texts.set("transport", describeStatusObservation({ kind: "transport", receivedAt: 0 }).join(" "));
  for (const result of [{ kind: "denied" }, { kind: "not_found" }, { kind: "unknown", stage: "media" }, { kind: "unknown", stage: "auth" }, { kind: "invalid_id" }]) {
    texts.set(`${result.kind}`, describeStatusObservation({ kind: "result", result, receivedAt: 0 }).join(" "));
  }
  assert.equal(new Set([texts.get("transport"), texts.get("denied"), texts.get("not_found"), texts.get("unknown")]).size, 4);
  for (const [kind, text] of texts) {
    assert.doesNotMatch(text, /\bdeleted\b/i, kind);
    assert.doesNotMatch(text, VERDICT, kind);
  }
  assert.match(texts.get("denied")!, /does not mean the file is private/i);
  assert.match(texts.get("not_found")!, /does not mean it is private/i);
});

test("helper: conflicting non-atomic observations are shown separately, never as a verdict", () => {
  const { describeStatusObservation } = helper();
  const conflicts = [
    confirmed(A, "uploading", "public", "live"),
    confirmed(A, "ready", "not_public", "blocked"),
    confirmed(A, "ready", "public", "none"),
    confirmed(A, "removed", "unknown", "unknown"),
  ];
  for (const result of conflicts) {
    const lines: string[] = describeStatusObservation({ kind: "result", result, receivedAt: 0 });
    assert.ok(lines.some((l) => /^Upload record:/.test(l)));
    assert.ok(lines.some((l) => /^Public gallery check \(separate read\):/.test(l)));
    assert.ok(lines.some((l) => /different moments, may disagree, and may already be out of date/.test(l)));
    assert.doesNotMatch(lines.join(" "), VERDICT);
  }
  const notPublic = describeStatusObservation({ kind: "result", result: conflicts[1], receivedAt: 0 }).join(" ");
  assert.match(notPublic, /does not mean it is private/);
});

test("helper: real action contract (stubbed Supabase only) feeds the checker without writes", async () => {
  const calls: string[] = [];
  const supabase = {
    auth: { getUser: async () => ({ data: { user: { id: OWNER } }, error: null }) },
    from(table: string) {
      const b: AnyRec = {};
      for (const op of ["select", "eq", "insert", "update", "delete", "upsert"]) b[op] = () => { calls.push(`${table}.${op}`); return b; };
      b.maybeSingle = async () => table === "media_assets"
        ? { data: { id: A, photographer_id: OWNER, status: "uploading" }, error: null }
        : { data: { published_at: "2026-11-01T00:00:00Z", withdrawn_at: null, blocked: false }, error: null };
      return b;
    },
    rpc: async (name: string) => { calls.push(`rpc.${name}`); return { data: true, error: null }; },
  };
  const load = loader({ hooks: {}, overrides: { "@/lib/supabase/server": { createClient: async () => supabase } } });
  const { getOwnerMediaStatusAction } = load(resolve(root, "app/actions/owner-media-status.ts"));
  const { createUploadStatusChecker, describeStatusObservation } = helper();
  const c = createUploadStatusChecker(getOwnerMediaStatusAction);
  c.request(A); await settle(); await settle();
  const last = c.getSnapshot()[A].last;
  assert.equal(last.kind, "result");
  assert.equal(last.result.kind, "confirmed");
  assert.equal(last.result.consistency, "non_atomic");
  const text = describeStatusObservation(last).join(" ");
  assert.match(text, /still marked as uploading/); assert.match(text, /was publicly visible when read/);
  assert.ok(!calls.some((c) => /insert|update|delete|upsert/.test(c)), calls.join(","));
  c.request("not-a-uuid"); await settle();
  assert.equal(c.getSnapshot()["not-a-uuid"].last.result.kind, "invalid_id");
});

// ---------------------------------------------------------------- components

const beach = { id: "beach", name: "Beach", timezone: "UTC" };
const photo = { name: "wave.jpg", type: "image/jpeg", size: 10 };

function ui(kind: "single" | "bulk", files: AnyRec[] = [photo]) {
  const slots: unknown[] = []; let cursor = 0; let tree: AnyRec;
  const uploads: unknown[][] = []; const statusCalls: string[] = [];
  let respond: (...a: unknown[]) => Promise<unknown> = async () => ({ ok: true, mediaId: A, publication: "private" });
  let status: (id: string) => Promise<unknown> = async (id) => ({ kind: "not_found", id });
  const hooks = {
    useState: (init: unknown) => { const i = cursor++; if (!(i in slots)) slots[i] = typeof init === "function" ? (init as () => unknown)() : init; return [slots[i], (n: unknown) => { slots[i] = typeof n === "function" ? (n as (v: unknown) => unknown)(slots[i]) : n; }]; },
    useRef: (init: unknown) => { const i = cursor++; return (slots[i] ??= { current: init }); },
    useMemo: (fn: () => unknown) => fn(), useCallback: (fn: unknown) => fn, useTransition: () => [false, (fn: () => void) => fn()],
    useSyncExternalStore: (_s: unknown, snap: () => unknown) => snap(),
  };
  const load = loader({ hooks, overrides: {
    "next/navigation": { useRouter: () => ({ refresh() {}, push() {} }) },
    "@/lib/media/upload-client": { uploadPrivateMediaFile: async (...a: unknown[]) => { uploads.push(a); return respond(...a); } },
    "@/app/actions/owner-media-status": { getOwnerMediaStatusAction: (id: string) => { statusCalls.push(id); return status(id); } },
  } });
  const [path, name, props] = kind === "single"
    ? ["studio/single-upload-form", "SingleUploadForm", { beaches: [beach] }]
    : ["studio/bulk-upload-queue", "BulkUploadQueue", { beaches: [beach], drops: [] }];
  const Component = load(resolve(root, "components", path + ".tsx"))[name];
  // Expand nested function components (UploadStatusCheck) so their output is inspectable.
  const expand = (v: Node): Node => {
    if (!v || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(expand);
    if (typeof v.type === "function") return expand(v.type(v.props));
    return { ...v, props: { ...v.props, children: expand(v.props?.children) } };
  };
  const render = () => { cursor = 0; tree = expand(Component(props)); return tree; };
  const all = () => { const r: AnyRec[] = []; (function walk(v: Node) { if (!v || typeof v !== "object") return; if (Array.isArray(v)) return v.forEach(walk); if (v.type) r.push(v); walk(v.props?.children); })(tree); return r; };
  const text = (n: unknown) => { let s = ""; (function walk(v: Node) { if (v == null || v === false) return; if (typeof v !== "object") { s += v; return; } if (Array.isArray(v)) return v.forEach(walk); walk(v.props?.children); })(n); return s; };
  const buttons = () => all().filter((n) => n.type === "button");
  const checkButtons = () => buttons().filter((b) => /status: /.test(b.props["aria-label"] ?? ""));
  const statusRegion = (id: string) => all().find((n) => n.props?.id === `upload-status-${id}`);
  let chosen = files;
  const fileInput = () => all().find((n) => n.type === "input" && n.props.type === "file")!;
  const form = () => ({ values: { beach_id: "beach", capture_local_date: "2026-01-01", capture_taken_local: "", submit_for_public: null }, elements: { namedItem: () => ({ files: chosen }) } });
  const submit = () => kind === "bulk" ? buttons()[0].props.onClick() : all().find((n) => n.type === "form")!.props.onSubmit({ currentTarget: form(), preventDefault() {} });
  const choose = (next: AnyRec[]) => { chosen = next; fileInput().props.onChange({ target: { files: next, value: "" } }); render(); };
  render(); if (kind === "bulk") choose(files);
  return { render, all, text, buttons, checkButtons, statusRegion, submit, choose, uploads, statusCalls,
    respond(fn: typeof respond) { respond = fn; }, status(fn: typeof status) { status = fn; } };
}

const lostFinalize = (mediaId: string) => async () => ({ ok: false, stage: "finalize", mediaId, finalization: "unknown", message: "Finalize acknowledgement lost." });

test("single: Check status appears for the saved upload, reads once, and leaves retry state untouched", async () => {
  const h = ui("single");
  assert.equal(h.checkButtons().length, 0, "no control before anything is saved");
  h.respond(lostFinalize(A)); h.submit(); await settle(); h.render();
  const [btn] = h.checkButtons();
  assert.ok(btn, "check control shown for the saved, unresolved upload");
  assert.match(btn.props.className, /min-h-11/);
  assert.equal(btn.props["aria-describedby"], `upload-status-${A}`);
  const region = h.statusRegion(A)!;
  assert.equal(region.props.role, "status"); assert.equal(region.props["aria-live"], "polite");
  const retryBefore = h.text(h.buttons().find((b) => b.props.type === "submit"));
  assert.equal(retryBefore, "Retry finalizing saved file");

  const d = deferred<unknown>(); h.status(() => d.promise);
  await settle(); h.render();
  assert.deepEqual(h.statusCalls, [], "statically imported action is not invoked by render or upload");
  btn.props.onClick(); h.render();
  assert.equal(h.checkButtons()[0].props.disabled, true, "duplicate click disabled while checking");
  h.checkButtons()[0].props.onClick(); // a stale handler still cannot start a second request
  await settle();
  assert.deepEqual(h.statusCalls, [A]);
  assert.match(h.text(h.statusRegion(A)), /Checking status/);

  d.resolve(confirmed(A, "ready", "public", "none")); await settle(); h.render();
  const shown = h.text(h.statusRegion(A));
  assert.match(shown, /Last check, received/);
  assert.match(shown, /Upload record: marked as ready/);
  assert.match(shown, /Public gallery check \(separate read\): was publicly visible when read; no publication request was found/);
  assert.match(shown, /may already be out of date/);
  assert.match(shown, /does not complete, publish, or remove this upload/);
  // Nothing was finalized/published/re-uploaded and the saved retry is retained.
  assert.equal(h.uploads.length, 1);
  assert.equal(h.text(h.buttons().find((b) => b.props.type === "submit")), retryBefore);
  assert.ok(h.all().some((n) => n.props?.role === "alert" && /finalization status is unknown/.test(h.text(n))));
  assert.equal(h.all().find((n) => n.type === "input" && n.props.type === "checkbox")!.props.checked, false, "consent untouched");
});

test("single: unresolved entries keep their own checks; a late reply for A never lands on B", async () => {
  const h = ui("single");
  h.respond(lostFinalize(A)); h.submit(); await settle(); h.render();
  const dA = deferred<unknown>(); const dB = deferred<unknown>();
  h.status((id) => (id === A ? dA.promise : dB.promise));
  h.checkButtons()[0].props.onClick();                 // check A (still current)
  h.choose([{ ...photo, name: "second.jpg" }]);         // A moves to "Earlier uploads"
  h.respond(lostFinalize(B)); h.submit(); await settle(); h.render();
  const unresolved = h.all().filter((n) => n.props?.["data-unresolved-media"]);
  assert.deepEqual(unresolved.map((n) => n.props["data-unresolved-media"]), [A], "A retained as unresolved");
  const bBtn = h.checkButtons().find((b) => /second\.jpg/.test(b.props["aria-label"]))!;
  bBtn.props.onClick();
  dB.resolve(confirmed(B, "uploading", "unknown", "unknown")); await settle();
  dA.resolve(confirmed(A, "removed", "not_public", "blocked")); await settle(); h.render();
  assert.match(h.text(h.statusRegion(B)), /still marked as uploading/);
  assert.doesNotMatch(h.text(h.statusRegion(B)), /removed/);
  assert.match(h.text(h.statusRegion(A)), /marked as removed/);
  assert.equal(h.all().filter((n) => n.props?.["data-unresolved-media"]).length, 1, "observation never discards the entry");
  assert.equal(h.uploads.length, 2);
});

test("single: a retry invalidates the earlier observation; a late reply from before it is dropped", async () => {
  const h = ui("single");
  h.respond(lostFinalize(A)); h.submit(); await settle(); h.render();
  const d = deferred<unknown>(); h.status(() => d.promise);
  h.checkButtons()[0].props.onClick();
  h.submit(); await settle(); h.render();            // explicit retry for A, fails again
  d.resolve(confirmed(A, "ready", "public", "live")); await settle(); h.render();
  assert.doesNotMatch(h.text(h.statusRegion(A)), /Last check/);
  assert.equal(h.uploads.length, 2);
});

test("bulk: per-item Check status; failure is shown, entries and retry buttons retained, no polling", async () => {
  const h = ui("bulk", [photo, { ...photo, name: "two.jpg" }]);
  h.respond(async (args: Node) => (args.file.name === "two.jpg" ? lostFinalize(B)() : { ok: false, stage: "publication", mediaId: A, publication: "unknown", message: "Lost." }));
  h.submit(); await settle(); await settle(); h.render();
  const checks = h.checkButtons();
  assert.equal(checks.length, 2);
  h.status((id) => (id === A ? Promise.reject(new Error("network")) : Promise.resolve({ kind: "denied" })));
  for (const b of checks) b.props.onClick();
  await settle(); h.render();
  assert.deepEqual(h.statusCalls.sort(), [A, B].sort());
  assert.match(h.text(h.statusRegion(A)), /did not complete \(connection or server problem\)/);
  assert.match(h.text(h.statusRegion(B)), /refused: you may be signed out/);
  for (const id of [A, B]) assert.doesNotMatch(h.text(h.statusRegion(id)), VERDICT);
  const labels = h.buttons().map((b) => h.text(b));
  assert.ok(labels.includes("Retry publication") && labels.includes("Retry finalizing"), labels.join("|"));
  assert.match(h.text(h.all().find((n) => n.type === "ul")), /publication status unknown/);
  await settle(); await settle();
  assert.equal(h.statusCalls.length, 2, "no automatic re-check");
  assert.equal(h.uploads.length, 2, "no automatic retry/finalize/publish");
});

test("bulk: Check status is disabled while the queue runs", async () => {
  const h = ui("bulk");
  h.respond(lostFinalize(A)); h.submit(); await settle(); h.render();
  const hold = deferred<unknown>(); h.respond(() => hold.promise);
  h.buttons().find((b) => /Retry finalizing/.test(h.text(b)))!.props.onClick(); h.render();
  for (const b of h.checkButtons()) assert.equal(b.props.disabled, true);
  hold.resolve({ ok: false, stage: "finalize", mediaId: A, finalization: "unknown", message: "Again." }); await settle(); h.render();
  assert.equal(h.checkButtons()[0].props.disabled, false);
});

test("source: no polling, persistence, or state mutation in the check path", () => {
  for (const f of ["components/studio/upload-status-check.tsx", "lib/media/upload-status-check.ts"]) {
    const s = readFileSync(resolve(root, f), "utf8");
    assert.doesNotMatch(s, /setInterval|setTimeout|localStorage|sessionStorage|indexedDB|useEffect/, f);
    assert.doesNotMatch(s, /finalize\w*\(|publish\w*\(|uploadPrivateMediaFile/, f);
  }
});
