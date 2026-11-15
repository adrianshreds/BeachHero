import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';

// Unknown Storage transfer (thrown upload rejection). Executes production
// upload-client.ts and the single/bulk TSX handlers with synthetic actions,
// Storage, and React hooks. A thrown mock is NOT proof of real Storage
// behaviour, bytes, Auth/RLS, browser hydration or a screen reader.
const root = fileURLToPath(new URL('../src/', import.meta.url));
const settle = () => new Promise(r => setImmediate(r));
const drain = async () => { for (let i = 0; i < 6; i++) await settle(); };
// Unknown bytes must never be described as any settled outcome.
const SETTLED_CLAIM = /\b(stored|saved|failed|public|private|privately|published)\b/i;

async function client({ storage = 'throw', publish = 'ok', finalize = 'ok' } = {}) {
  const calls = { prepare: 0, upload: 0, finalize: 0, publish: 0, failed: 0 };
  // Argument log kept apart from `calls` so existing exact count assertions hold.
  const log = { prepare: [], finalize: [], publish: [] };
  const context = vm.createContext({ console, Number, Promise, setTimeout, clearTimeout });
  const actions = {
    prepareMediaUploadAction: async args => { log.prepare.push(args); calls.prepare++; return { ok: true, mediaId: `reserved-${calls.prepare}`, storagePath: `owner/reserved-${calls.prepare}.jpg` }; },
    finalizeMediaUploadAction: async args => { log.finalize.push(args); calls.finalize++; if ((typeof finalize === 'function' ? finalize(calls.finalize) : finalize) === 'throw') throw Error('lost'); return { ok: true }; },
    markMediaUploadFailedAction: async () => { calls.failed++; return { ok: true }; },
    requestMediaPublicationAction: async id => { log.publish.push(id); calls.publish++; if ((typeof publish === 'function' ? publish(calls.publish) : publish) === 'throw') throw Error('lost'); return { ok: true }; },
  };
  const storageClient = { createClient: () => ({ storage: { from: () => ({ upload: async () => {
    calls.upload++;
    const mode = typeof storage === 'function' ? storage(calls.upload) : storage;
    if (mode === 'throw') throw Error('synthetic lost Storage acknowledgement');
    if (mode === 'returned') return { error: { message: 'Synthetic returned Storage error' } };
    return { error: null };
  } }) } }) };
  async function load(path) {
    const mod = new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(new URL('../src/' + path, import.meta.url), 'utf8')), { context });
    await mod.link(async name => {
      if (name === '@/lib/media/upload-rules') { const m = await load('lib/media/upload-rules.ts'); await m.evaluate(); return m; }
      const values = name === '@/app/actions/studio' ? actions : name === '@/lib/supabase/client' ? storageClient : null;
      assert.ok(values, 'unexpected dependency ' + name);
      return new vm.SyntheticModule(Object.keys(values), function () { for (const [k, v] of Object.entries(values)) this.setExport(k, v); }, { context });
    });
    return mod;
  }
  const mod = await load('lib/media/upload-client.ts'); await mod.evaluate();
  return { calls, log, upload: mod.namespace.uploadPrivateMediaFile };
}

const photo = { name: 'wave.jpg', type: 'image/jpeg', size: 100 };
const base = { file: photo, beachId: 'beach', captureLocalDate: '2026-11-13', captureTakenLocal: '' };
const beach = { id: 'beach', name: 'Beach', timezone: 'UTC' };
// The harness does not expand child components; find the Check status element by props.
const statusCheckFor = (h, id) => h.all().find(n => typeof n.type === 'function' && n.type.name === 'UploadStatusCheck' && n.props.mediaId === id);

function ui(kind, files = [photo], propsOverride) {
  const [path, name, defaultProps] = kind === 'single'
    ? ['studio/single-upload-form', 'SingleUploadForm', { beaches: [beach] }]
    : ['studio/bulk-upload-queue', 'BulkUploadQueue', { beaches: [beach], drops: [] }];
  let props = propsOverride ?? defaultProps;
  const slots = []; let cursor = 0, tree; const calls = []; const statusReads = [];
  let respond = async () => ({ ok: true, mediaId: 'x', publication: 'private' });
  const state = init => { const i = cursor++; if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init; return [slots[i], n => { slots[i] = typeof n === 'function' ? n(slots[i]) : n; }]; };
  const hooks = { useState: state, useRef: init => { const i = cursor++; return slots[i] ??= { current: init }; }, useMemo: fn => fn(), useCallback: fn => fn, useTransition: () => [false, fn => fn()], useSyncExternalStore: (_s, snap) => snap() };
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename);
    const exports = {}; cache.set(filename, exports);
    const out = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    vm.runInNewContext(out, { exports, navigator: { onLine: true }, window: new EventTarget(), console, crypto, Intl,
      FormData: class { constructor(f) { this.values = f.values; } get(k) { return this.values[k] ?? null; } },
      require(imported) {
        if (imported === 'react') return hooks;
        if (imported === 'react/jsx-runtime') return { jsx: (type, p) => ({ type, props: p }), jsxs: (type, p) => ({ type, props: p }) };
        if (imported === 'next/navigation') return { useRouter: () => ({ refresh() {}, push() {} }) };
        if (imported === '@/lib/media/upload-client') return { uploadPrivateMediaFile: async (...a) => { calls.push(a); return respond(...a); } };
        if (imported === '@/app/actions/owner-media-status') return { getOwnerMediaStatusAction: async id => { statusReads.push(id); return { ok: true, status: 'ready', visibility: 'public' }; } };
        const b = imported.startsWith('@/') ? resolve(root, imported.slice(2)) : resolve(dirname(filename), imported);
        const t = [b, b + '.ts', b + '.tsx'].find(f => existsSync(f)); assert.ok(t, imported); return load(t);
      } }, { filename });
    return exports;
  }
  const Component = load(resolve(root, 'components', path + '.tsx'))[name];
  // `commit: false` models a render React discards: callback refs, which React
  // calls only in the commit phase, are not invoked for it.
  const render = ({ commit = true } = {}) => {
    cursor = 0; tree = Component(props);
    if (commit) for (const n of all()) if (typeof n.props?.ref === 'function') n.props.ref({});
    return tree;
  };
  const setProps = (next, options) => { props = next; render(options); };
  const all = () => { const r = []; (function walk(v) { if (!v || typeof v !== 'object') return; if (Array.isArray(v)) return v.forEach(walk); if (v.type) r.push(v); walk(v.props?.children); })(tree); return r; };
  const nodes = type => all().filter(n => n.type === type);
  const text = n => { let s = ''; (function walk(v) { if (v == null || v === false) return; if (typeof v !== 'object') { s += v; return; } if (Array.isArray(v)) return v.forEach(walk); walk(v.props?.children); })(n); return s; };
  const fileInput = () => nodes('input').find(n => n.props.type === 'file');
  let chosen = files;
  const form = () => ({ values: { beach_id: 'beach', capture_local_date: '2026-11-13', capture_taken_local: '', submit_for_public: nodes('input').find(n => n.props.type === 'checkbox')?.props.checked ? 'on' : null }, elements: { namedItem: () => ({ files: chosen }) } });
  // Captures the ACTUAL handler function from the current render (not a wrapper
  // that looks up the latest handler at call time), so stale-closure cases are real.
  const submitHandler = () => {
    if (kind === 'bulk') return nodes('button')[0].props.onClick;
    const onSubmit = nodes('form')[0].props.onSubmit;
    return () => onSubmit({ currentTarget: form(), preventDefault() {} });
  };
  const submit = () => submitHandler()();
  const choose = next => { chosen = next; fileInput().props.onChange({ target: { files: next, value: '' } }); render(); };
  const setPublish = on => { nodes('input').find(n => n.props.type === 'checkbox').props.onChange({ target: { checked: on } }); render(); };
  render(); if (kind === 'bulk') choose(files);
  return { render, setProps, nodes, all, text, fileInput, submit, submitHandler, choose, setPublish, calls, statusReads, respond(fn) { respond = fn; } };
}

async function helpers() {
  const single = readFileSync(new URL('../src/components/studio/single-upload-form.tsx', import.meta.url), 'utf8');
  const slice = single.slice(single.indexOf('type UploadFailure ='), single.indexOf('type UnresolvedUpload ='));
  const mod = new vm.SourceTextModule(stripTypeScriptTypes(slice), { context: vm.createContext({}) });
  await mod.link(() => { throw Error('helpers must stay import-free'); });
  await mod.evaluate();
  return mod.namespace;
}

// ---------- client ----------
test('client: thrown Storage upload keeps reserved id as typed unknown transfer; no markFailed/finalize/publish/reupload', async () => {
  const real = await client();
  const result = await real.upload({ ...base, submitForPublic: true });
  assert.equal(result.ok, false);
  assert.equal(result.mediaId, 'reserved-1');
  assert.equal(result.stage, 'upload');
  assert.equal(result.transfer, 'unknown');
  assert.equal(result.publication, undefined);
  assert.equal(result.finalization, undefined);
  assert.match(result.message, /unknown/i);
  assert.doesNotMatch(result.message, SETTLED_CLAIM);
  assert.deepEqual(real.calls, { prepare: 1, upload: 1, finalize: 0, publish: 0, failed: 0 });
});

// Integration reconciliation 1/2: this control previously pinned the pre-fix
// returned-error behaviour (mark failed, drop id) while only the thrown branch
// was repaired. The separately accepted returned-error client now applies the
// same safety contract: a returned Storage error does not prove non-acceptance.
test('client: returned Storage error keeps reserved id as typed unknown transfer; no markFailed/finalize/publish/reupload; no raw upstream text', async () => {
  const real = await client({ storage: 'returned' });
  const result = await real.upload({ ...base, submitForPublic: true });
  assert.equal(result.ok, false);
  assert.equal(result.mediaId, 'reserved-1');
  assert.equal(result.stage, 'upload');
  assert.equal(result.transfer, 'unknown');
  assert.equal(result.publication, undefined);
  assert.equal(result.finalization, undefined);
  assert.equal(typeof result.message, 'string');
  assert.ok(result.message.trim().length > 0, 'honest non-empty message');
  assert.ok(!result.message.includes('Synthetic returned Storage error'), 'raw upstream diagnostic is not surfaced');
  // Eligible prepare + exactly one transfer; zero cleanup, finalize, publish or re-upload.
  assert.deepEqual(real.calls, { prepare: 1, upload: 1, finalize: 0, publish: 0, failed: 0 });
});

// ---------- shared saved-state helper ----------
test('helper: unknown transfer and ID-only failures never become finalize/publication; unknown is sticky', async () => {
  const { nextSavedUploadState, savedUploadMessage } = await helpers();
  const unknown = { ok: false, stage: 'upload', transfer: 'unknown', mediaId: 'r', message: 'Upload outcome unknown.' };
  const s = nextSavedUploadState(undefined, unknown);
  assert.deepEqual({ ...s }, { mediaId: 'r', stage: 'upload', uncertain: true });
  const idOnly = nextSavedUploadState(undefined, { ok: false, mediaId: 'r', message: 'x' });
  assert.equal(idOnly.stage, 'upload'); assert.equal(idOnly.uncertain, true);
  // A later stage-less failure cannot upgrade a prior unknown transfer.
  assert.equal(nextSavedUploadState(s, { ok: false, mediaId: 'r', message: 'x' }).stage, 'upload');
  assert.equal(nextSavedUploadState(s, { ok: false, message: 'x' }).stage, 'upload');
  const copy = savedUploadMessage(s, unknown);
  assert.match(copy, /unknown/i); assert.match(copy, /new file|choose/i);
  assert.doesNotMatch(copy, SETTLED_CLAIM);
  assert.doesNotMatch(copy, /retry (publication|finaliz)/i);
});

test('helper control: real finalize/publication failures and prior saved stage still retry', async () => {
  const { nextSavedUploadState } = await helpers();
  assert.equal(nextSavedUploadState(undefined, { ok: false, stage: 'finalize', finalization: 'unknown', mediaId: 'm', message: 'x' }).stage, 'finalize');
  const pub = nextSavedUploadState(undefined, { ok: false, stage: 'publication', publication: 'unknown', mediaId: 'm', message: 'x' });
  assert.equal(pub.stage, 'publication'); assert.equal(pub.uncertain, true);
  // Thrown caller wrapper on a saved retry keeps the earlier explicit stage.
  assert.equal(nextSavedUploadState(pub, { ok: false, mediaId: 'm', message: 'x' }).stage, 'publication');
});

// ---------- single form ----------
test('single+real client: unknown transfer blocks resubmit of the same item via button and stale/direct handler; new file allowed', async () => {
  const real = await client({ storage: n => n === 1 ? 'throw' : 'ok' });
  const h = ui('single'); h.respond(input => real.upload(input));
  h.setPublish(true);
  const stale = h.submitHandler();
  h.submit(); await drain(); h.render();
  const alert = h.text(h.all().find(n => n.props?.role === 'alert'));
  assert.match(alert, /unknown/i); assert.doesNotMatch(alert, SETTLED_CLAIM);
  assert.match(h.text(h.all().find(n => n.type === 'form')), /reserved-1/);
  const button = h.nodes('button').find(b => b.props.type === 'submit');
  assert.equal(button.props.disabled, true, 'primary action is unavailable for the unknown item');
  assert.doesNotMatch(h.text(button), /retry/i);
  // Status check remains available and observational only.
  const check = statusCheckFor(h, 'reserved-1');
  assert.ok(check); assert.ok(!check.props.disabled);
  h.submit(); await drain(); stale(); await drain(); h.render();
  assert.equal(h.calls.length, 1, 'no replay through current or stale handlers');
  assert.deepEqual([real.calls.prepare, real.calls.upload, real.calls.finalize, real.calls.publish, real.calls.failed], [1, 1, 0, 0, 0]);
  // Explicit observational read through the real checker the form passes in.
  check.props.checker.request('reserved-1'); await drain(); h.render();
  assert.deepEqual(h.statusReads, ['reserved-1']);
  assert.equal(h.nodes('button').find(b => b.props.type === 'submit').props.disabled, true, 'status read cannot authorize');
  h.submit(); await drain();
  assert.equal(h.calls.length, 1);
  // Distinct new selection is a fresh upload; the unknown id is preserved, not replayed.
  const other = { ...photo, name: 'other.jpg' }; h.choose([other]);
  assert.equal(h.nodes('button').find(b => b.props.type === 'submit').props.disabled, false);
  h.submit(); await drain(); h.render();
  assert.equal(h.calls.length, 2); assert.equal(h.calls[1][0].savedMediaId, undefined); assert.equal(h.calls[1][0].file, other);
  assert.ok(statusCheckFor(h, 'reserved-1'), 'status check stays available for the retained id');
  const unresolved = h.all().find(n => n.props?.['data-unresolved-media'] === 'reserved-1');
  assert.ok(unresolved, 'unknown entry is retained after new selection');
  assert.match(h.text(unresolved), /unknown/i);
  assert.doesNotMatch(h.text(unresolved).split('·')[1].split('Your')[0], SETTLED_CLAIM);
});

test('single control: real publication failure retry remains available', async () => {
  const real = await client({ storage: 'ok', publish: 'throw' });
  const h = ui('single'); h.respond(input => real.upload(input));
  h.setPublish(true); h.submit(); await drain(); h.render();
  const button = h.nodes('button').find(b => b.props.type === 'submit');
  assert.equal(button.props.disabled, false); assert.match(h.text(button), /Retry publication/);
});

// ---------- bulk queue ----------
test('bulk+real client: unknown item is not retryable by row, Retry failed, Start queue or stale handlers; id kept; siblings retry', async () => {
  const second = { ...photo, name: 'second.jpg' };
  const real = await client({ storage: n => n === 1 ? 'throw' : 'ok' });
  let publishThrows = true;
  const h = ui('bulk', [photo, second]);
  h.respond(async input => {
    if (input.file === second && publishThrows) { publishThrows = false; return { ok: false, stage: 'publication', publication: 'unknown', mediaId: 'sib', message: 'Publication outcome unknown (no response).' }; }
    return real.upload(input);
  });
  h.setPublish(true);
  const stale = h.submitHandler();
  h.submit(); await drain(); h.render();
  const rows = h.nodes('li');
  const unknownRow = rows.find(r => /wave\.jpg/.test(h.text(r)));
  assert.match(h.text(unknownRow), /reserved-1/);
  assert.match(h.text(unknownRow), /unknown/i);
  assert.doesNotMatch(h.text(unknownRow).replace(/wave\.jpg/, ''), SETTLED_CLAIM);
  const rowButtons = h.nodes('button').filter(b => /wave\.jpg/.test(b.props['aria-label'] ?? ''));
  assert.ok(!rowButtons.some(b => /retry/i.test(b.props['aria-label'])), 'no retry control for unknown item');
  assert.ok(!rowButtons.some(b => /^Remove/.test(b.props['aria-label'])), 'unknown identity is not removable');
  assert.ok(statusCheckFor(h, 'reserved-1'));
  const before = h.calls.length;
  stale(); await drain();
  h.nodes('button').find(b => h.text(b) === 'Retry failed').props.onClick(); await drain();
  h.render(); h.nodes('button')[0].props.onClick(); await drain(); h.render();
  const retriedFiles = h.calls.slice(before).map(c => c[0].file);
  assert.ok(!retriedFiles.includes(photo), 'unknown item never replayed');
  assert.ok(retriedFiles.includes(second), 'sibling saved publication retry still runs');
  assert.ok(h.calls.slice(before).every(c => c[0].savedMediaId !== 'reserved-1'));
  assert.equal(h.calls.filter(c => c[0].file === photo).length, 1, 'unknown item sent exactly once');
  // Stale-handler correction: the pre-run handler selects the sibling from CURRENT
  // state, so it is a saved publication retry (same id, no new reservation), once.
  assert.deepEqual(h.calls.filter(c => c[0].file === second).map(c => c[0].savedMediaId ?? null), [null, 'sib'], 'sibling: one fresh send, then exactly one saved retry');
  assert.equal(real.calls.failed, 0, 'unknown transfer is never marked failed');
  // Clear list keeps the unresolved unknown identity.
  h.nodes('button').find(b => h.text(b) === 'Clear list').props.onClick(); h.render();
  assert.ok(h.nodes('li').some(r => /reserved-1/.test(h.text(r))));
});

// ---------- correction 1: actual captured-handler counterexamples ----------
test('single+real client: submit captured after unknown result, then new file chosen, cannot publish old id or pair new file with it', async () => {
  const real = await client({ storage: n => n === 1 ? 'throw' : 'ok' });
  const h = ui('single'); h.respond(input => real.upload(input));
  h.setPublish(true); h.submit(); await drain(); h.render();
  const captured = h.submitHandler(); // actual onSubmit closing over the unknown saved state
  const other = { ...photo, name: 'other.jpg' }; h.choose([other]);
  h.setPublish(true);
  captured(); await drain(); h.render();
  assert.deepEqual(h.calls.map(c => [c[0].file.name, c[0].savedMediaId ?? null]), [['wave.jpg', null]], 'captured stale submit sends nothing');
  assert.deepEqual([real.calls.prepare, real.calls.upload, real.calls.finalize, real.calls.publish, real.calls.failed], [1, 1, 0, 0, 0]);
  assert.ok(h.all().find(n => n.props?.['data-unresolved-media'] === 'reserved-1'), 'earlier unknown id retained');
  // Positive control: the genuinely current handler uploads the new file fresh.
  h.submit(); await drain(); h.render();
  assert.deepEqual(h.calls.map(c => [c[0].file.name, c[0].savedMediaId ?? null]), [['wave.jpg', null], ['other.jpg', null]]);
  assert.deepEqual([real.calls.prepare, real.calls.upload, real.calls.publish], [2, 2, 1]);
  assert.ok(h.all().find(n => n.props?.['data-unresolved-media'] === 'reserved-1'));
});

for (const control of ['Clear list', 'Remove']) {
  test(`bulk+real client: ${control} captured before upload cannot discard a later unknown row`, async () => {
    const real = await client();
    const h = ui('bulk'); h.respond(input => real.upload(input));
    const captured = control === 'Clear list'
      ? h.nodes('button').find(b => h.text(b) === 'Clear list').props.onClick
      : h.nodes('button').find(b => b.props['aria-label'] === 'Remove wave.jpg from list').props.onClick;
    h.submit(); await drain(); h.render();
    assert.ok(statusCheckFor(h, 'reserved-1'), 'unknown row present before captured control');
    captured(); h.render();
    assert.equal(h.nodes('li').filter(r => /reserved-1/.test(h.text(r))).length, 1, 'unknown row retained');
    assert.ok(statusCheckFor(h, 'reserved-1'), 'status entry retained');
    assert.deepEqual([real.calls.upload, real.calls.finalize, real.calls.publish, real.calls.failed], [1, 0, 0, 0]);
  });
}

test('bulk: ID-only (normalized unknown) failure blocks a pre-run Start queue handler', async () => {
  const h = ui('bulk');
  h.respond(async () => ({ ok: false, mediaId: 'id-only', message: 'unconfirmed' }));
  const start = h.submitHandler(); // actual pre-run onClick
  start(); await drain(); h.render();
  assert.match(h.text(h.nodes('li')[0]), /unknown/i);
  start(); await drain(); h.render();
  h.nodes('button')[0].props.onClick(); await drain();
  assert.equal(h.calls.length, 1, 'ID-only unknown item is never sent again');
  assert.ok(statusCheckFor(h, 'id-only'));
});

test('bulk control: known publication failure still retries from current and pre-run handlers', async () => {
  const h = ui('bulk'); let n = 0;
  h.respond(async input => (++n === 1
    ? { ok: false, stage: 'publication', publication: 'unknown', mediaId: 'saved', message: 'Publication outcome unknown (no response).' }
    : { ok: true, mediaId: input.savedMediaId, publication: 'published' }));
  h.setPublish(true);
  h.submit(); await drain(); h.render();
  const retry = h.nodes('button').find(b => /Retry publication: wave\.jpg/.test(b.props['aria-label'] ?? ''));
  assert.ok(retry); retry.props.onClick(); await drain();
  assert.equal(h.calls.length, 2); assert.equal(h.calls[1][0].savedMediaId, 'saved');
});

// ---------- integration reconciliation 1/2: returned-error through real UI handlers ----------
// Real upload-client.ts with a synthetic Storage client that RETURNS an error
// (mocked boundary: no real Storage, bytes, Auth/RLS or browser).
test('single+real client: returned Storage error is unknown; current and captured handlers cannot resend it; new file is fresh', async () => {
  const real = await client({ storage: n => n === 1 ? 'returned' : 'ok' });
  const h = ui('single'); h.respond(input => real.upload(input));
  h.setPublish(true);
  const stale = h.submitHandler(); // actual pre-run onSubmit
  h.submit(); await drain(); h.render();
  assert.ok(h.all().find(n => n.props?.role === 'alert'), 'outcome is announced');
  assert.match(h.text(h.all().find(n => n.type === 'form')), /reserved-1/);
  assert.equal(h.nodes('button').find(b => b.props.type === 'submit').props.disabled, true);
  assert.ok(statusCheckFor(h, 'reserved-1'), 'observational status check available');
  const captured = h.submitHandler(); // actual onSubmit closing over the unknown state
  h.submit(); await drain(); stale(); await drain(); captured(); await drain(); h.render();
  assert.equal(h.calls.length, 1, 'no resend through current, pre-run or captured handlers');
  assert.deepEqual([real.calls.prepare, real.calls.upload, real.calls.finalize, real.calls.publish, real.calls.failed], [1, 1, 0, 0, 0]);
  // Positive control: a distinct new selection uploads fresh; the unknown id is kept, not replayed.
  const other = { ...photo, name: 'other.jpg' }; h.choose([other]);
  h.submit(); await drain(); h.render();
  assert.equal(h.calls.length, 2); assert.equal(h.calls[1][0].file, other); assert.equal(h.calls[1][0].savedMediaId, undefined);
  assert.ok(h.all().find(n => n.props?.['data-unresolved-media'] === 'reserved-1'), 'unknown id retained');
  assert.equal(real.calls.failed, 0);
});

test('bulk+real client: returned Storage error row is unknown; not resent by row, Retry failed, Start queue or pre-run handler', async () => {
  const real = await client({ storage: 'returned' });
  const h = ui('bulk'); h.respond(input => real.upload(input));
  h.setPublish(true);
  const stale = h.submitHandler(); // actual pre-run Start queue onClick
  h.submit(); await drain(); h.render();
  const row = h.nodes('li').find(r => /wave\.jpg/.test(h.text(r)));
  assert.match(h.text(row), /reserved-1/);
  const rowButtons = h.nodes('button').filter(b => /wave\.jpg/.test(b.props['aria-label'] ?? ''));
  assert.ok(!rowButtons.some(b => /retry/i.test(b.props['aria-label'])), 'no retry control for unknown item');
  assert.ok(statusCheckFor(h, 'reserved-1'));
  stale(); await drain();
  h.render();
  const retryFailed = h.nodes('button').find(b => h.text(b) === 'Retry failed');
  assert.ok(retryFailed, 'Retry failed control is rendered');
  assert.equal(retryFailed.props.disabled, true, 'Retry failed is disabled when only an unknown row failed');
  // Direct invocation bypasses the disabled attribute and must still do no work.
  retryFailed.props.onClick(); await drain();
  h.render(); h.nodes('button')[0].props.onClick(); await drain(); h.render();
  assert.equal(h.calls.length, 1, 'unknown item sent exactly once');
  assert.deepEqual([real.calls.prepare, real.calls.upload, real.calls.finalize, real.calls.publish, real.calls.failed], [1, 1, 0, 0, 0]);
  assert.ok(h.nodes('li').some(r => /reserved-1/.test(h.text(r))), 'unknown row retained');
});

// ---------- stale-handler correction: sibling selection from current state ----------
// Actual component + production upload-client.ts with mocked actions/Storage.
// Handlers are the real onClick functions captured from an earlier render, so
// their `items` closure is genuinely stale. Not browser/React-scheduler proof.
const sends = h => h.calls.map(c => [c[0].file.name, c[0].savedMediaId ?? null]);

test('bulk+real client: pre-run Start handler after success does not upload the done item again; fresh file uploads once', async () => {
  const real = await client({ storage: 'ok' });
  const h = ui('bulk'); h.respond(input => real.upload(input));
  const stale = h.submitHandler(); // actual pre-run Start queue onClick
  h.submit(); await drain(); h.render();
  assert.match(h.text(h.nodes('li')[0]), /saved privately/);
  const captured = h.submitHandler(); // actual post-run onClick
  stale(); await drain(); captured(); await drain(); h.render();
  assert.deepEqual(sends(h), [['wave.jpg', null]], 'successful item is never uploaded again');
  assert.deepEqual([real.calls.prepare, real.calls.upload, real.calls.finalize, real.calls.publish, real.calls.failed], [1, 1, 1, 0, 0]);
  // Positive control: a legitimately added fresh file uploads, once, without a saved id.
  const other = { ...photo, name: 'other.jpg' }; h.choose([other]);
  h.submit(); await drain(); stale(); await drain(); h.render();
  assert.deepEqual(sends(h), [['wave.jpg', null], ['other.jpg', null]]);
  assert.deepEqual([real.calls.prepare, real.calls.upload, real.calls.finalize], [2, 2, 2]);
  assert.equal(h.nodes('li').filter(r => /saved privately/.test(h.text(r))).length, 2);
});

test('bulk+real client: stale handlers after publication failure retry only the saved sibling, exactly once, by saved id', async () => {
  const second = { ...photo, name: 'second.jpg' };
  const real = await client({ storage: 'ok' });
  let failSecond = true;
  const h = ui('bulk', [photo, second]);
  h.respond(async input => {
    if (input.file === second && failSecond) { failSecond = false; return { ok: false, stage: 'publication', publication: 'unknown', mediaId: 'sib', message: 'Publication outcome unknown (no response).' }; }
    return real.upload(input);
  });
  h.setPublish(true);
  const stale = h.submitHandler(); // pre-run Start: its snapshot shows both rows queued
  h.submit(); await drain(); h.render();
  const retryRow = h.nodes('button').find(b => b.props['aria-label'] === 'Retry publication: second.jpg');
  assert.ok(retryRow, 'saved sibling offers explicit publication retry');
  const capturedRetryFailed = h.nodes('button').find(b => h.text(b) === 'Retry failed').props.onClick;
  const capturedRow = retryRow.props.onClick;
  stale(); await drain(); h.render();
  // Later stale/captured handlers find nothing eligible in the current state.
  capturedRetryFailed(); await drain(); capturedRow(); await drain(); stale(); await drain(); h.render();
  assert.deepEqual(sends(h), [['wave.jpg', null], ['second.jpg', null], ['second.jpg', 'sib']]);
  assert.equal(h.calls[2][0].resumeFrom, undefined, 'publication retry, not finalize resume');
  assert.deepEqual([real.calls.prepare, real.calls.upload, real.calls.finalize, real.calls.publish, real.calls.failed], [1, 1, 1, 2, 0]);
  assert.equal(h.nodes('li').filter(r => /published publicly/.test(h.text(r))).length, 2);
  const retryFailed = h.nodes('button').find(b => h.text(b) === 'Retry failed');
  assert.ok(retryFailed); assert.equal(retryFailed.props.disabled, true);
});

test('bulk+real client: mixed unknown + publication failure + success; stale/captured handlers keep unknown blocked and retry the saved sibling once', async () => {
  const second = { ...photo, name: 'second.jpg' };
  const third = { ...photo, name: 'third.jpg' };
  const real = await client({ storage: n => n === 1 ? 'throw' : 'ok' });
  let failSecond = true;
  const h = ui('bulk', [photo, second, third]);
  h.respond(async input => {
    if (input.file === second && failSecond) { failSecond = false; return { ok: false, stage: 'publication', publication: 'unknown', mediaId: 'sib', message: 'Publication outcome unknown (no response).' }; }
    return real.upload(input);
  });
  h.setPublish(true);
  const stale = h.submitHandler();
  h.submit(); await drain(); h.render();
  const text = name => h.text(h.nodes('li').find(r => h.text(r).includes(name)));
  assert.match(text('wave.jpg'), /unknown/i); assert.match(text('wave.jpg'), /reserved-1/);
  assert.match(text('second.jpg'), /publication/i);
  assert.match(text('third.jpg'), /published publicly/);
  const retryFailed = h.nodes('button').find(b => h.text(b) === 'Retry failed');
  assert.ok(retryFailed); assert.equal(retryFailed.props.disabled, false, 'saved sibling is eligible');
  const captured = retryFailed.props.onClick;
  stale(); await drain(); captured(); await drain(); h.render();
  h.nodes('button')[0].props.onClick(); await drain(); h.render();
  assert.deepEqual(sends(h), [['wave.jpg', null], ['second.jpg', null], ['third.jpg', null], ['second.jpg', 'sib']]);
  assert.deepEqual([real.calls.prepare, real.calls.upload, real.calls.finalize, real.calls.publish, real.calls.failed], [2, 2, 1, 2, 0]);
  assert.match(text('wave.jpg'), /unknown/i);
  assert.ok(statusCheckFor(h, 'reserved-1'), 'unknown id stays observable');
  assert.match(text('second.jpg'), /published publicly/);
});

// ---------- correction 1: run settings come from the live form at dispatch ----------
// Real component + production upload-client.ts, mocked actions/Storage. Handlers
// are captured from an earlier render; edits go through the real control
// onChange handlers. Not browser/React-scheduler, Auth/RLS or DB proof.
const beach2 = { id: 'beach-2', name: 'Second Beach', timezone: 'UTC' };
const drop2 = { id: 'drop-2', title: 'Dawn', beach_id: 'beach-2', capture_local_date: '2026-11-10' };
const twoBeaches = { beaches: [beach, beach2], drops: [drop2] };
const control = (h, type) => h.nodes('input').find(n => n.props.type === type);
const setTime = (h, value) => { control(h, 'time').props.onChange({ target: { value } }); h.render(); };
const setDate = (h, value) => { control(h, 'date').props.onChange({ target: { value } }); h.render(); };
const setBeach = (h, value) => { h.nodes('select')[0].props.onChange({ target: { value } }); h.render(); };
const setDrop = (h, value) => { h.nodes('select')[1].props.onChange({ target: { value } }); h.render(); };
const facts = a => [a.beachId, a.surfDropId, a.captureLocalDate, a.captureTakenLocal, a.intendedVisibility];

test('bulk+real client c1: Start captured while Publish is checked, then unchecked before invocation, publishes nothing', async () => {
  const real = await client({ storage: 'ok' });
  const h = ui('bulk'); h.respond(input => real.upload(input));
  h.setPublish(true);
  const captured = h.submitHandler(); // closure holds submitForPublic === true
  h.setPublish(false);
  captured(); await drain(); h.render();
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0][0].submitForPublic, false);
  assert.equal(real.log.prepare[0].intendedVisibility, 'private');
  assert.deepEqual(real.log.publish, [], 'no publication request without current consent');
  assert.match(h.text(h.nodes('li')[0]), /saved privately/);
});

test('bulk+real client c1: saved publication retry captured while checked, then unchecked, sends no publication', async () => {
  const real = await client({ storage: 'ok', publish: n => n === 1 ? 'throw' : 'ok' });
  const h = ui('bulk'); h.respond(input => real.upload(input));
  h.setPublish(true); h.submit(); await drain(); h.render();
  assert.deepEqual(real.log.publish, ['reserved-1']);
  const row = h.nodes('button').find(b => b.props['aria-label'] === 'Retry publication: wave.jpg');
  assert.ok(row);
  const capturedRow = row.props.onClick;
  const capturedRetryFailed = h.nodes('button').find(b => h.text(b) === 'Retry failed').props.onClick;
  h.setPublish(false);
  capturedRow(); await drain(); capturedRetryFailed(); await drain(); h.render();
  assert.ok(h.calls.slice(1).length >= 1, 'retry dispatched through the real client');
  assert.ok(h.calls.slice(1).every(c => c[0].savedMediaId === 'reserved-1' && c[0].submitForPublic === false));
  assert.deepEqual(real.log.publish, ['reserved-1'], 'no further publication request');
  assert.deepEqual([real.calls.prepare, real.calls.upload], [1, 1], 'never re-uploaded');
});

test('bulk+real client c1 positive: Start captured while unchecked, then checked before invocation, requests publication', async () => {
  const real = await client({ storage: 'ok' });
  const h = ui('bulk'); h.respond(input => real.upload(input));
  const captured = h.submitHandler(); // closure holds submitForPublic === false
  h.setPublish(true);
  captured(); await drain(); h.render();
  assert.equal(h.calls[0][0].submitForPublic, true);
  assert.equal(real.log.prepare[0].intendedVisibility, 'public');
  assert.deepEqual(real.log.publish, ['reserved-1']);
  assert.match(h.text(h.nodes('li')[0]), /published publicly/);
});

test('bulk+real client c1: fresh item uses the current beach, Drop, date and time, not the captured ones', async () => {
  const real = await client({ storage: 'ok' });
  const h = ui('bulk', [photo], twoBeaches); h.respond(input => real.upload(input));
  setTime(h, '06:30');
  const captured = h.submitHandler(); // closure: beach, no Drop, today's date, 06:30
  setDrop(h, 'drop-2'); // real control also switches beach and date
  setTime(h, '07:15');
  captured(); await drain(); h.render();
  assert.deepEqual(facts(real.log.prepare[0]), ['beach-2', 'drop-2', '2026-11-10', '07:15', 'private']);
  // Explicit beach change clears the Drop through the real control.
  const second = { ...photo, name: 'second.jpg' }; h.choose([second]);
  const captured2 = h.submitHandler();
  setBeach(h, 'beach'); setDate(h, '2026-11-12');
  captured2(); await drain(); h.render();
  assert.deepEqual(facts(real.log.prepare[1]), ['beach', null, '2026-11-12', '07:15', 'private']);
});

test('bulk+real client c1: time cleared after capture stays unknown (empty), never coerced', async () => {
  const real = await client({ storage: 'ok' });
  const h = ui('bulk'); h.respond(input => real.upload(input));
  setTime(h, '06:30');
  const captured = h.submitHandler();
  setTime(h, '');
  captured(); await drain(); h.render();
  assert.equal(h.calls[0][0].captureTakenLocal, '');
  assert.equal(real.log.prepare[0].captureTakenLocal, '', 'unknown time is not filled from midnight, now or the captured value');
  assert.ok(!('captureTakenAt' in real.log.prepare[0]));
});

test('bulk+real client c1: saved retries keep their saved identity; later form edits never rewrite capture metadata', async () => {
  const second = { ...photo, name: 'second.jpg' };
  const real = await client({ storage: 'ok', finalize: n => n === 1 ? 'throw' : 'ok', publish: n => n === 1 ? 'throw' : 'ok' });
  const h = ui('bulk', [photo, second], twoBeaches); h.respond(input => real.upload(input));
  setTime(h, '06:30'); h.setPublish(true);
  h.submit(); await drain(); h.render();
  // wave: finalize lost (saved finalize); second: finalized, publication lost (saved publication).
  assert.ok(h.nodes('button').find(b => b.props['aria-label'] === 'Retry finalizing: wave.jpg'));
  assert.ok(h.nodes('button').find(b => b.props['aria-label'] === 'Retry publication: second.jpg'));
  const original = real.log.prepare.map(facts);
  const capturedRetry = h.nodes('button').find(b => h.text(b) === 'Retry failed').props.onClick;
  setDrop(h, 'drop-2'); setTime(h, '');
  capturedRetry(); await drain(); h.render();
  assert.equal(real.log.prepare.length, 2, 'no new reservation, so no capture facts resent');
  assert.deepEqual(real.log.prepare.map(facts), original);
  assert.deepEqual(real.log.finalize.map(a => JSON.stringify(a)).sort(), ['{"mediaId":"reserved-1"}', '{"mediaId":"reserved-1"}', '{"mediaId":"reserved-2"}'], 'finalize carries only the saved id');
  // Publish stays checked: the finalize retry then publishes, and the publication retry publishes the same saved id.
  assert.deepEqual([...real.log.publish].sort(), ['reserved-1', 'reserved-2', 'reserved-2']);
  assert.equal(real.calls.upload, 2, 'nothing re-uploaded');
  assert.ok(h.calls.slice(2).every(c => ['reserved-1', 'reserved-2'].includes(c[0].savedMediaId)));
});

// ---------- correction 2: settings are locked for the active batch ----------
// Replaces the c1 test that edited settings mid-run: those controls are now
// disabled while running and every change handler/setter is a synchronous no-op.
const settingControls = h => ({
  publish: control(h, 'checkbox'), time: control(h, 'time'), date: control(h, 'date'),
  beach: h.nodes('select')[0], drop: h.nodes('select')[1],
});
const LOCKED_COPY = /settings are fixed for this batch/i;
const visibleText = h => h.text(h.all()[0]);

async function lockedRun({ checked, attempt }) {
  const second = { ...photo, name: 'second.jpg' };
  const third = { ...photo, name: 'third.jpg' };
  const real = await client({ storage: 'ok' });
  let release; const gate = new Promise(r => { release = r; });
  const h = ui('bulk', [photo, second, third], twoBeaches);
  // Hold both workers so third is dispatched only after the attempted changes.
  h.respond(async input => { if (input.file !== third) await gate; return real.upload(input); });
  setTime(h, '06:30'); h.setPublish(checked);
  const handlersOf = c => Object.fromEntries(Object.entries(c).map(([k, n]) => [k, n.props.onChange]));
  const preRun = handlersOf(settingControls(h)); // captured before start
  assert.ok(Object.values(settingControls(h)).every(n => !n.props.disabled), 'editable before start');
  assert.doesNotMatch(visibleText(h), LOCKED_COPY);
  const run = h.submitHandler()(); await drain(); h.render();
  const locked = settingControls(h);
  for (const [name, n] of Object.entries(locked)) assert.equal(n.props.disabled, true, `${name} disabled while running`);
  assert.match(visibleText(h), LOCKED_COPY);
  assert.doesNotMatch(visibleText(h).match(/[^.]*settings are fixed for this batch[^.]*\./i)[0], /withdraw|recall|undo|cancel|unpublish/i);
  // Direct calls bypass `disabled`: pre-run captured and in-run handlers both no-op.
  for (const c of [preRun, handlersOf(locked)]) {
    c.publish({ target: { checked: attempt } });
    c.time({ target: { value: '07:00' } });
    c.date({ target: { value: '2026-11-01' } });
    c.beach({ target: { value: 'beach-2' } });
    c.drop({ target: { value: 'drop-2' } });
  }
  h.render();
  const after = settingControls(h);
  assert.equal(after.publish.props.checked, checked, 'visible Publish choice unchanged');
  const date = after.date.props.value;
  assert.notEqual(date, '2026-11-01');
  assert.equal(after.time.props.value, '06:30'); assert.equal(after.beach.props.value, 'beach'); assert.equal(after.drop.props.value, '');
  release(); await run; await drain(); h.render();
  assert.deepEqual(h.calls.map(c => [c[0].file.name, c[0].beachId, c[0].surfDropId, c[0].captureTakenLocal, c[0].submitForPublic]),
    [['wave.jpg', 'beach', null, '06:30', checked], ['second.jpg', 'beach', null, '06:30', checked], ['third.jpg', 'beach', null, '06:30', checked]],
    'third file uses the original explicit choice');
  assert.ok(h.calls.every(c => c[0].captureLocalDate === date), 'date unchanged for the batch');
  assert.equal(real.log.publish.length, checked ? 3 : 0);
  // Completion reopens every control and drops the locked message.
  const reopened = settingControls(h);
  for (const [name, n] of Object.entries(reopened)) assert.ok(!n.props.disabled, `${name} re-enabled after the batch`);
  assert.doesNotMatch(visibleText(h), LOCKED_COPY);
  assert.equal(reopened.publish.props.checked, checked);
  // Next run honours the newly chosen intent and settings; nothing replays.
  h.setPublish(!checked); setTime(h, '07:45');
  const fourth = { ...photo, name: 'fourth.jpg' }; h.choose([fourth]);
  h.submit(); await drain(); h.render();
  assert.equal(h.calls.length, 4, 'earlier items not replayed');
  assert.deepEqual([h.calls[3][0].file.name, h.calls[3][0].captureTakenLocal, h.calls[3][0].submitForPublic], ['fourth.jpg', '07:45', !checked]);
  assert.equal(real.log.publish.length, checked ? 3 : 1);
  return h;
}

test('bulk+real client c2: checked batch locks controls; attempted uncheck (captured + in-run handlers) is a no-op; third file keeps the original consent; reopens after', async () => {
  await lockedRun({ checked: true, attempt: false });
});

test('bulk+real client c2: unchecked batch cannot be switched to publish mid-run; third stays private; next run can publish', async () => {
  await lockedRun({ checked: false, attempt: true });
});

// Exercises completion with failed results; the outer catch shares the same `finally`.
test('bulk+real client c2: a batch that ends in failures re-enables the settings', async () => {
  const h = ui('bulk');
  h.respond(async () => { throw Error('caller crash'); });
  h.setPublish(true);
  h.submit(); await drain(); h.render();
  for (const [name, n] of Object.entries(settingControls(h))) assert.ok(!n.props.disabled, `${name} re-enabled`);
  assert.doesNotMatch(visibleText(h), LOCKED_COPY);
  h.setPublish(false);
  assert.equal(control(h, 'checkbox').props.checked, false, 'pre-start editing works again');
});

// ---------- correction 2: committed option lists for older handlers ----------
test('bulk+real client c2: handler captured before a committed prop refresh accepts newly valid options', async () => {
  const real = await client({ storage: 'ok' });
  const h = ui('bulk'); h.respond(input => real.upload(input));
  const captured = h.submitHandler(); // props: one beach, no Drops
  h.setProps(twoBeaches); // committed refresh
  setDrop(h, 'drop-2');
  captured(); await drain(); h.render();
  assert.deepEqual(facts(real.log.prepare[0]), ['beach-2', 'drop-2', '2026-11-10', '', 'private']);
});

test('bulk+real client c2: handler captured before a committed refresh rejects a Drop that is no longer offered', async () => {
  const real = await client({ storage: 'ok' });
  const h = ui('bulk', [photo], twoBeaches); h.respond(input => real.upload(input));
  setDrop(h, 'drop-2');
  const captured = h.submitHandler(); // closure still lists drop-2
  h.setProps({ beaches: [beach, beach2], drops: [] }); // committed: drop-2 gone
  captured(); await drain(); h.render();
  assert.equal(h.calls.length, 0, 'obsolete Drop is not dispatched');
  assert.match(h.text(h.all().find(n => n.props?.role === 'alert')), /Choose the beach and Surf Drop again/);
  assert.ok(Object.values(settingControls(h)).every(n => !n.props.disabled), 'no batch started, settings stay editable');
});

test('bulk+real client c2 control: options from a render that never commits are not trusted', async () => {
  const real = await client({ storage: 'ok' });
  const h = ui('bulk'); h.respond(input => real.upload(input));
  const captured = h.submitHandler();
  const beachChange = h.nodes('select')[0].props.onChange; // committed control
  h.setProps(twoBeaches, { commit: false }); // speculative render only
  beachChange({ target: { value: 'beach-2' } });
  captured(); await drain();
  assert.equal(h.calls.length, 0, 'beach-2 is not yet a committed option');
  h.setProps(twoBeaches); // now committed
  captured(); await drain();
  assert.equal(h.calls.length, 1);
  assert.equal(real.log.prepare[0].beachId, 'beach-2');
});

// ---------- correction 3: no new dispatch while the root is detached ----------
// `rootRef` is the component's actual callback ref from a committed render; the
// harness calls it as React does: node on commit attach, null on detach.
const rootRef = h => h.all()[0].props.ref;

test('bulk+real client c3: after root detach a captured Start starts nothing; committed reattach restores dispatch', async () => {
  const real = await client({ storage: 'ok' });
  const h = ui('bulk'); h.respond(input => real.upload(input));
  const captured = h.submitHandler();
  const ref = rootRef(h);
  ref(null); // unmount / detach
  captured(); await drain();
  assert.equal(h.calls.length, 0, 'no new dispatch while detached');
  assert.deepEqual([real.calls.prepare, real.calls.upload, real.calls.finalize, real.calls.publish], [0, 0, 0, 0]);
  ref({}); // committed reattach
  captured(); await drain(); h.render();
  assert.deepEqual(sends(h), [['wave.jpg', null]], 'dispatch works again after reattach');
  assert.match(h.text(h.nodes('li')[0]), /saved privately/);
});

test('bulk+real client c3: captured saved-publication retries are refused while detached, then retry once after reattach', async () => {
  const real = await client({ storage: 'ok', publish: n => n === 1 ? 'throw' : 'ok' });
  const h = ui('bulk'); h.respond(input => real.upload(input));
  h.setPublish(true); h.submit(); await drain(); h.render();
  const row = h.nodes('button').find(b => b.props['aria-label'] === 'Retry publication: wave.jpg').props.onClick;
  const retryFailed = h.nodes('button').find(b => h.text(b) === 'Retry failed').props.onClick;
  const ref = rootRef(h);
  ref(null);
  row(); await drain(); retryFailed(); await drain();
  assert.deepEqual(real.log.publish, ['reserved-1'], 'no publication request while detached');
  assert.equal(h.calls.length, 1);
  ref({});
  row(); await drain(); retryFailed(); await drain(); h.render();
  assert.deepEqual(sends(h), [['wave.jpg', null], ['wave.jpg', 'reserved-1']], 'exactly one saved retry after reattach');
  assert.deepEqual(real.log.publish, ['reserved-1', 'reserved-1']);
  assert.equal(real.calls.upload, 1);
});

test('bulk+real client c3 control: props refresh in React order (old ref null, then new ref attach) keeps live options', async () => {
  const real = await client({ storage: 'ok' });
  const h = ui('bulk'); h.respond(input => real.upload(input));
  const captured = h.submitHandler();
  const oldRef = rootRef(h);
  h.setProps(twoBeaches, { commit: false });
  const newRef = rootRef(h);
  assert.notEqual(oldRef, newRef, 'refreshed options give a new callback');
  oldRef(null); newRef({});
  setDrop(h, 'drop-2');
  captured(); await drain();
  assert.deepEqual(facts(real.log.prepare[0]), ['beach-2', 'drop-2', '2026-11-10', '', 'private']);
});

test('bulk+real client c3: an old callback null arriving after the new attach does not invalidate the live root', async () => {
  const real = await client({ storage: 'ok' });
  const h = ui('bulk'); h.respond(input => real.upload(input));
  const captured = h.submitHandler();
  const oldRef = rootRef(h);
  h.setProps(twoBeaches); // committed: new callback attached
  setDrop(h, 'drop-2');
  oldRef(null); // late detach of the superseded callback; no render after it
  captured(); await drain();
  assert.equal(h.calls.length, 1, 'the newer attach still allows dispatch');
  assert.deepEqual(facts(real.log.prepare[0]), ['beach-2', 'drop-2', '2026-11-10', '', 'private']);
});

test('bulk+real client c3 control: StrictMode-style attach, detach, reattach of one callback still dispatches', async () => {
  const real = await client({ storage: 'ok' });
  const h = ui('bulk'); h.respond(input => real.upload(input));
  const captured = h.submitHandler();
  const ref = rootRef(h);
  ref({}); ref(null); ref({});
  captured(); await drain();
  assert.equal(h.calls.length, 1);
});

test('bulk+real client c3: detach during a running batch lets it finish (incl. sent publication) and releases the lock', async () => {
  const second = { ...photo, name: 'second.jpg' };
  const real = await client({ storage: 'ok' });
  let release; const gate = new Promise(r => { release = r; });
  const h = ui('bulk', [photo, second]);
  h.respond(async input => { await gate; return real.upload(input); });
  h.setPublish(true);
  const ref = rootRef(h);
  const run = h.submitHandler()(); await drain();
  ref(null); // detached while both items are in flight
  release(); await run; await drain();
  assert.deepEqual(sends(h), [['wave.jpg', null], ['second.jpg', null]], 'in-flight items complete; nothing new added');
  assert.deepEqual([real.calls.finalize, real.log.publish.length], [2, 2], 'already-started publication is not cancelled');
  ref({}); h.render();
  for (const [name, n] of Object.entries(settingControls(h))) assert.ok(!n.props.disabled, `${name} re-enabled after cleanup`);
  const third = { ...photo, name: 'third.jpg' }; h.choose([third]);
  h.submit(); await drain();
  assert.deepEqual(sends(h).at(-1), ['third.jpg', null], 'lock was released by the batch cleanup');
  assert.equal(h.calls.length, 3);
});
