import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';

// HERO-45 lane 6. Two layers, both executing production source:
// 1. lib/media/upload-client.ts with synthetic server actions / Storage / video probe.
// 2. Single + bulk upload TSX with deterministic hook state and a synthetic
//    upload client. Not browser hydration, real Storage, Auth/RLS or a screen reader.
const root = fileURLToPath(new URL('../src/', import.meta.url));
const settle = () => new Promise(r => setImmediate(r));

// ---------- layer 1: upload client ----------
async function client({ duration = 10, finalize = 'ok', publish = 'ok' } = {}) {
  const calls = { prepare: 0, upload: 0, finalize: 0, publish: 0, failed: 0 };
  const context = vm.createContext({
    console, Number, Promise, setTimeout, clearTimeout,
    URL: { createObjectURL: () => 'blob:synthetic', revokeObjectURL() {} },
    document: { createElement() { const v = { duration, removeAttribute() {}, load() {}, set src(_) { queueMicrotask(() => v.onloadedmetadata?.()); } }; return v; } },
  });
  const outcome = (mode, ok) => mode === 'throw' ? Promise.reject(new Error('network')) : Promise.resolve(typeof mode === 'object' ? mode : mode === 'ok' ? ok : { ok: false, message: 'Synthetic ' + mode });
  const actions = {
    prepareMediaUploadAction: async () => { calls.prepare++; return { ok: true, mediaId: 'saved', storagePath: 'owner/2026/saved.mp4' }; },
    finalizeMediaUploadAction: () => { calls.finalize++; return outcome(typeof finalize === 'function' ? finalize(calls.finalize) : finalize, { ok: true, mediaId: 'saved' }); },
    markMediaUploadFailedAction: async () => { calls.failed++; return { ok: true }; },
    requestMediaPublicationAction: () => { calls.publish++; return outcome(typeof publish === 'function' ? publish(calls.publish) : publish, { ok: true }); },
  };
  const cache = new Map();
  async function load(path) {
    if (cache.has(path)) return cache.get(path);
    const mod = new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(new URL('../src/' + path, import.meta.url), 'utf8')), { context });
    cache.set(path, mod);
    await mod.link(async name => {
      if (name === '@/lib/media/upload-rules') return load('lib/media/upload-rules.ts');
      const values = name === '@/app/actions/studio' ? actions : name === '@/lib/supabase/client'
        ? { createClient: () => ({ storage: { from: () => ({ upload: async () => { calls.upload++; return { error: null }; } }) } }) } : null;
      assert.ok(values, 'unexpected dependency ' + name);
      return new vm.SyntheticModule(Object.keys(values), function () { for (const [k, v] of Object.entries(values)) this.setExport(k, v); }, { context });
    });
    return mod;
  }
  const mod = await load('lib/media/upload-client.ts'); await mod.evaluate();
  return { calls, upload: mod.namespace.uploadPrivateMediaFile };
}
const video = { name: 'clip.mp4', type: 'video/mp4', size: 100 };
const base = { file: video, beachId: 'beach', captureLocalDate: '2026-11-13', captureTakenLocal: '09:00' };

test('client: stages are reported in order; private upload never reports publishing', async () => {
  const h = await client(); const stages = [];
  assert.equal((await h.upload({ ...base, onStage: s => stages.push(s) })).ok, true);
  assert.deepEqual(stages, ['checking', 'uploading', 'finalizing']);
  const p = await client(); const pub = [];
  assert.equal((await p.upload({ ...base, submitForPublic: true, onStage: s => pub.push(s) })).publication, 'published');
  assert.deepEqual(pub, ['checking', 'uploading', 'finalizing', 'publishing']);
});

test('client: local preflight failures are tagged validation and never reach the server', async () => {
  for (const input of [{ ...base, file: { ...video, size: 52_428_801 } }, { ...base, file: { ...video, type: 'text/plain' } }]) {
    const h = await client(); const r = await h.upload(input);
    assert.equal(r.ok, false); assert.equal(r.stage, 'validation'); assert.equal(h.calls.prepare + h.calls.upload, 0);
  }
  const long = await client({ duration: 20.01 }); const r = await long.upload(base);
  assert.equal(r.stage, 'validation'); assert.equal(long.calls.upload, 0);
  const exact = await client({ duration: 20 }); assert.equal((await exact.upload(base)).ok, true); // positive control: exactly 20 s
  const max = await client(); assert.equal((await max.upload({ ...base, file: { ...video, size: 52_428_800 } })).ok, true); // positive control: exactly 50 MiB
});

for (const mode of ['rejected', 'throw']) {
  test(`client: finalize ${mode} keeps the stored asset id; retry finalizes it without a second upload`, async () => {
    const h = await client({ finalize: n => n === 1 ? mode : 'ok' });
    const first = await h.upload({ ...base, submitForPublic: true });
    assert.equal(first.ok, false); assert.equal(first.stage, 'finalize'); assert.equal(first.mediaId, 'saved');
    // No typed backend discriminator: a returned ok:false is as unclassified as a throw.
    assert.equal(first.finalization, 'unknown');
    assert.doesNotMatch(first.message, /not finalized/i);
    assert.equal(h.calls.publish, 0);
    const retry = await h.upload({ ...base, submitForPublic: true, savedMediaId: 'saved', resumeFrom: 'finalize' });
    assert.equal(retry.ok, true); assert.equal(retry.publication, 'published');
    assert.deepEqual([h.calls.prepare, h.calls.upload, h.calls.finalize, h.calls.publish], [1, 1, 2, 1]);
  });
}

test('client: lost finalize ack, then "only uploading" rejection, is never reported as success and never publishes', async () => {
  const h = await client({ finalize: n => n === 1 ? 'throw' : 'rejected' });
  const first = await h.upload({ ...base, submitForPublic: true });
  assert.equal(first.finalization, 'unknown'); assert.match(first.message, /unknown/i);
  const retry = await h.upload({ ...base, submitForPublic: true, savedMediaId: 'saved', resumeFrom: 'finalize' });
  assert.equal(retry.ok, false); assert.equal(retry.stage, 'finalize'); assert.equal(retry.finalization, 'unknown'); assert.equal(retry.mediaId, 'saved');
  assert.doesNotMatch(retry.message, /not finalized|\bready\b|success/i);
  assert.deepEqual([h.calls.prepare, h.calls.upload, h.calls.finalize, h.calls.publish], [1, 1, 2, 0]);
});

test('client: lost publication ack is unknown and never claims private/not public', async () => {
  const h = await client({ publish: 'throw' });
  const r = await h.upload({ ...base, submitForPublic: true });
  assert.equal(r.ok, false); assert.equal(r.stage, 'publication'); assert.equal(r.publication, 'unknown'); assert.equal(r.mediaId, 'saved');
  assert.match(r.message, /may already be public/i); assert.doesNotMatch(r.message, /not public|privately/i);
  // c3: the action uses one shape for refusals and RPC/fetch errors, so a returned failure is unknown too.
  const returned = await (await client({ publish: 'TypeError: fetch failed' })).upload({ ...base, submitForPublic: true });
  assert.equal(returned.publication, 'unknown'); assert.equal(returned.mediaId, 'saved');
  assert.match(returned.message, /may already be public/i); assert.match(returned.message, /fetch failed/); assert.doesNotMatch(returned.message, NOT_PUBLIC_CLAIM_C);
});

test('client: returned RPC transport error from finalize is unknown, keeps id, no reupload, no publish', async () => {
  const h = await client({ finalize: n => n === 1 ? 'TypeError: fetch failed' : 'ok' });
  const r = await h.upload({ ...base, submitForPublic: true });
  assert.equal(r.ok, false); assert.equal(r.stage, 'finalize'); assert.equal(r.finalization, 'unknown'); assert.equal(r.mediaId, 'saved');
  assert.doesNotMatch(r.message, /not finalized/i); assert.match(r.message, /fetch failed/);
  assert.equal(h.calls.publish, 0);
  const retry = await h.upload({ ...base, submitForPublic: true, savedMediaId: 'saved', resumeFrom: 'finalize' });
  assert.equal(retry.publication, 'published');
  assert.deepEqual([h.calls.prepare, h.calls.upload, h.calls.finalize, h.calls.publish], [1, 1, 2, 1]);
});

test('client: saved publication retry with publish unchecked sends nothing and keeps the id', async () => {
  const h = await client();
  for (const submitForPublic of [false, undefined]) {
    const r = await h.upload({ ...base, savedMediaId: 'saved', submitForPublic });
    assert.equal(r.ok, false); assert.equal(r.stage, 'publication'); assert.equal(r.publication, 'not_requested'); assert.equal(r.mediaId, 'saved');
    assert.match(r.message, /not requested/i); assert.match(r.message, /does not withdraw/i);
    assert.doesNotMatch(r.message, /privately|not public|is private|keeps? (it |the file )?private/i);
  }
  assert.deepEqual([h.calls.prepare, h.calls.upload, h.calls.finalize, h.calls.publish], [0, 0, 0, 0]);
});

test('client: positive control — saved publication retry with affirmative intent only publishes', async () => {
  const h = await client({ duration: 21 }); const r = await h.upload({ ...base, savedMediaId: 'saved', submitForPublic: true });
  assert.equal(r.ok, true); assert.deepEqual([h.calls.prepare, h.calls.upload, h.calls.finalize, h.calls.publish], [0, 0, 0, 1]);
});

const NOT_PUBLIC_CLAIM_C = /privately|not public/i;
const OVERPROMISE = /find (this|the) media id|search (for|by)|look ?up (this|the) (media )?id|reconciliation required|will be reconciled|guarantee/i;

// ---------- layer 2: components ----------
const beach = { id: 'beach', name: 'Beach', timezone: 'UTC' };
const photo = { name: 'wave.jpg', type: 'image/jpeg', size: 10 };
function ui(kind, files = [photo], extraProps = {}, formValues = {}) {
  const pushes = [];
  const [path, name, props] = kind === 'single'
    ? ['studio/single-upload-form', 'SingleUploadForm', { beaches: [beach], ...extraProps }]
    : ['studio/bulk-upload-queue', 'BulkUploadQueue', { beaches: [beach], drops: [] }];
  const slots = []; let cursor = 0, tree; const calls = [];
  let respond = async () => ({ ok: true, mediaId: 'saved', publication: 'private' });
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
        if (imported === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
        if (imported === 'next/navigation') return { useRouter: () => ({ refresh() {}, push(href) { pushes.push(href); } }) };
        if (imported === '@/lib/media/upload-client') return { uploadPrivateMediaFile: async (...a) => { calls.push(a); return respond(...a); } };
        // HERO-45 server-action boundary (statically imported by the Check status control); no test here clicks it.
        if (imported === '@/app/actions/owner-media-status') return { getOwnerMediaStatusAction: () => { throw new Error('owner status action must only run on an explicit Check status click'); } };
        const b = imported.startsWith('@/') ? resolve(root, imported.slice(2)) : resolve(dirname(filename), imported);
        const t = [b, b + '.ts', b + '.tsx'].find(f => existsSync(f)); assert.ok(t, imported); return load(t);
      } }, { filename });
    return exports;
  }
  const Component = load(resolve(root, 'components', path + '.tsx'))[name];
  const render = () => { cursor = 0; tree = Component(props); return tree; };
  const all = () => { const r = []; (function walk(v) { if (!v || typeof v !== 'object') return; if (Array.isArray(v)) return v.forEach(walk); if (v.type) r.push(v); walk(v.props?.children); })(tree); return r; };
  const nodes = type => all().filter(n => n.type === type);
  const text = n => { let s = ''; (function walk(v) { if (v == null || v === false) return; if (typeof v !== 'object') { s += v; return; } if (Array.isArray(v)) return v.forEach(walk); walk(v.props?.children); })(n); return s; };
  const byId = id => all().find(n => n.props?.id === id);
  const fileInput = () => nodes('input').find(n => n.props.type === 'file');
  let chosen = files;
  // Native FormData includes the checkbox only when it is checked.
  const form = () => ({ values: { beach_id: 'beach', capture_local_date: '2026-01-01', capture_taken_local: '09:00', submit_for_public: nodes('input').find(n => n.props.type === 'checkbox')?.props.checked ? 'on' : null, ...formValues }, elements: { namedItem: () => ({ files: chosen }) } });
  const submit = () => kind === 'bulk' ? nodes('button')[0].props.onClick() : nodes('form')[0].props.onSubmit({ currentTarget: form(), preventDefault() {} });
  const choose = next => { chosen = next; fileInput().props.onChange({ target: { files: next, value: '' } }); render(); };
  render(); if (kind === 'bulk') choose(files);
  return { render, nodes, all, text, byId, fileInput, submit, choose, calls, pushes, respond(fn) { respond = fn; }, setChosen(next) { chosen = next; } };
}
const describedBy = (h, n) => (n.props['aria-describedby'] ?? '').split(/\s+/).filter(Boolean).map(id => h.byId(id)).filter(Boolean).map(h.text).join(' ');

test('single: file input describes limits; invalid file is announced as alert and tied to the input', async () => {
  const h = ui('single', [{ ...photo, type: 'text/plain' }]);
  assert.match(describedBy(h, h.fileInput()), /50 MB/); assert.match(describedBy(h, h.fileInput()), /20 seconds/);
  assert.notEqual(h.fileInput().props['aria-invalid'], true);
  h.submit(); await settle(); h.render();
  assert.equal(h.calls.length, 0);
  assert.equal(h.fileInput().props['aria-invalid'], true);
  assert.match(describedBy(h, h.fileInput()), /Unsupported file type/);
  assert.ok(h.all().some(n => n.props?.role === 'alert' && /Unsupported file type/.test(h.text(n))));
});

test('single: missing file is an alert on the input, not a silent status', async () => {
  const h = ui('single', []); h.submit(); await settle(); h.render();
  assert.equal(h.fileInput().props['aria-invalid'], true);
  assert.ok(h.all().some(n => n.props?.role === 'alert' && /Choose a photo or video/.test(h.text(n))));
});

const live = h => h.all().filter(n => n.props?.role === 'status' || n.props?.role === 'alert').map(h.text).join(' | ');
const NOT_PUBLIC_CLAIM = /privately|not public/i;

test('single: publication stage is labelled pending, not uploading; acknowledged rejection makes no visibility claim', async () => {
  const h = ui('single'); let finish;
  h.respond(input => new Promise(r => { input.onStage?.('publishing'); finish = r; }));
  h.choose([photo]); h.nodes('input').find(n => n.props.type === 'checkbox').props.onChange({ target: { checked: true } }); h.render();
  h.submit(); await settle(); h.render();
  assert.match(live(h), /saved/i); assert.match(live(h), /publication pending/i); assert.doesNotMatch(live(h), /uploading/i);
  assert.doesNotMatch(live(h), NOT_PUBLIC_CLAIM);
  finish({ ok: false, stage: 'publication', mediaId: 'saved', publication: 'not_confirmed', message: 'Publication not confirmed.' }); await settle(); h.render();
  assert.match(live(h), /saved/i); assert.match(live(h), /not confirmed/i);
  assert.doesNotMatch(live(h), /published publicly/i); assert.doesNotMatch(live(h), NOT_PUBLIC_CLAIM);
  assert.match(h.text(h.nodes('button')[0]), /Retry publication/);
});

test('single: lost publication ack stays UNKNOWN, warns it may be public, retries the same saved id', async () => {
  const h = ui('single');
  h.respond(async () => ({ ok: false, stage: 'publication', mediaId: 'saved', publication: 'unknown', message: 'Publication outcome unknown. This media may already be public. Retry publication for the same saved media.' }));
  h.submit(); await settle(); h.render();
  assert.match(live(h), /unknown/i); assert.match(live(h), /may already be public/i); assert.doesNotMatch(live(h), NOT_PUBLIC_CLAIM);
  h.respond(async () => ({ ok: true, mediaId: 'saved', publication: 'published' })); h.submit(); await settle();
  assert.equal(h.calls[1][0].savedMediaId, 'saved'); assert.equal(h.calls[1][0].resumeFrom, undefined);
});

test('single: lost finalize ack then "only uploading" rejection stays unknown/reconciliation, never success or not-finalized', async () => {
  const h = ui('single');
  h.respond(async () => ({ ok: false, stage: 'finalize', finalization: 'unknown', mediaId: 'saved', message: 'Finalization outcome unknown.' }));
  h.submit(); await settle(); h.render();
  assert.match(live(h), /unknown/i); assert.doesNotMatch(live(h), /not finalized/i);
  h.respond(async () => ({ ok: false, stage: 'finalize', finalization: 'rejected', mediaId: 'saved', message: 'Only uploading media can be finalized.' }));
  h.submit(); await settle(); h.render();
  assert.equal(h.calls[1][0].savedMediaId, 'saved'); assert.equal(h.calls[1][0].resumeFrom, 'finalize');
  assert.match(live(h), /unknown/i); assert.match(live(h), /reconciliation/i);
  assert.doesNotMatch(live(h), /not finalized|upload ready|published|uploaded/i);
  h.submit(); await settle(); assert.equal(h.calls[2][0].resumeFrom, 'finalize'); assert.equal(h.calls[2][0].savedMediaId, 'saved');
});

test('single: acknowledged finalize rejection (no prior uncertainty) is reported as not finalized', async () => {
  const h = ui('single');
  h.respond(async () => ({ ok: false, stage: 'finalize', finalization: 'rejected', mediaId: 'saved', message: 'File stored privately but not finalized: Could not finalize upload.' }));
  h.submit(); await settle(); h.render();
  assert.match(live(h), /not finalized/i); assert.doesNotMatch(live(h), /reconciliation/i);
});

test('single: selecting B while A is pending cannot bind A\'s saved id to B', async () => {
  const fileA = { ...photo, name: 'a.jpg' }, fileB = { ...photo, name: 'b.jpg' };
  const h = ui('single', [fileA]); let finish;
  h.respond(() => new Promise(r => { finish = r; }));
  h.submit(); await settle(); h.render();
  assert.equal(h.fileInput().props.disabled, true);
  const target = { files: [fileB], value: 'C:\\fakepath\\b.jpg' };
  h.fileInput().props.onChange({ target }); h.render();
  assert.equal(target.value, ''); // guarded: B selection reset
  finish({ ok: false, stage: 'finalize', finalization: 'rejected', mediaId: 'saved-A', message: 'Could not finalize upload.' }); await settle(); h.render();
  h.respond(async () => ({ ok: true, mediaId: 'saved-A', publication: 'private' }));
  h.setChosen([]); h.submit(); await settle();
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1][0].file, fileA); assert.equal(h.calls[1][0].savedMediaId, 'saved-A'); assert.equal(h.calls[1][0].resumeFrom, 'finalize');
  assert.ok(!h.calls.some(c => c[0].file === fileB && c[0].savedMediaId));
});

test('single: negative control — B chosen after A settles uploads B fresh', async () => {
  const fileB = { ...photo, name: 'b.jpg' };
  const h = ui('single'); h.respond(async () => ({ ok: false, stage: 'finalize', finalization: 'rejected', mediaId: 'saved-A', message: 'x' }));
  h.submit(); await settle(); h.render(); assert.notEqual(h.fileInput().props.disabled, true);
  h.choose([fileB]); h.respond(async () => ({ ok: true, mediaId: 'b', publication: 'private' })); h.submit(); await settle();
  assert.equal(h.calls[1][0].file, fileB); assert.equal(h.calls[1][0].savedMediaId, undefined);
});

test('single: finalize failure retries the stored asset with resumeFrom, not a new upload', async () => {
  const h = ui('single'); h.respond(async () => ({ ok: false, stage: 'finalize', mediaId: 'saved', message: 'Could not finalize upload.' }));
  h.submit(); await settle(); h.render();
  h.respond(async () => ({ ok: true, mediaId: 'saved', publication: 'private' })); h.submit(); await settle();
  assert.equal(h.calls[1][0].savedMediaId, 'saved'); assert.equal(h.calls[1][0].resumeFrom, 'finalize');
});

test('single: choosing a different file after a saved failure uploads that file, not the old saved id', async () => {
  const h = ui('single'); h.respond(async () => ({ ok: false, stage: 'publication', mediaId: 'saved', message: 'Publication not confirmed.' }));
  h.submit(); await settle(); h.render();
  const other = { ...photo, name: 'other.jpg' }; h.choose([other]);
  h.respond(async () => ({ ok: true, mediaId: 'new', publication: 'private' })); h.submit(); await settle();
  assert.equal(h.calls[1][0].savedMediaId, undefined); assert.equal(h.calls[1][0].file, other);
});

test('bulk: no nested interactive drop zone; native file input is labelled and keyboard reachable', () => {
  const h = ui('bulk');
  assert.equal(h.all().filter(n => n.type === 'div' && n.props.role === 'button').length, 0);
  const input = h.fileInput(); assert.notEqual(input.props.tabIndex, -1); assert.notEqual(input.props['aria-hidden'], true);
  const labelled = h.nodes('label').some(l => (input.props.id && l.props.htmlFor === input.props.id) || JSON.stringify(l).includes('"type":"file"'));
  assert.ok(labelled || input.props['aria-label']);
  assert.match(describedBy(h, input), /50 MB/); assert.match(describedBy(h, input), /20 seconds/);
});

test('bulk: invalid files are marked invalid, never sent, and can be removed by an accessible button', async () => {
  const bad = { ...photo, name: 'notes.txt', type: 'text/plain' };
  const h = ui('bulk', [photo, bad]);
  h.submit(); await settle(); h.render();
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0][0].file, photo);
  const retryAll = h.nodes('button').find(b => /Retry failed/.test(h.text(b)));
  assert.equal(retryAll.props.disabled, true);
  const item = h.nodes('li').find(li => /notes\.txt/.test(h.text(li)));
  assert.match(h.text(item), /Unsupported file type/);
  assert.ok(!h.nodes('button').some(b => /retry/i.test(h.text(b)) && /notes\.txt/.test(b.props['aria-label'] ?? '')));
  const remove = h.nodes('button').find(b => /Remove/.test(h.text(b)) && /notes\.txt/.test(b.props['aria-label'] ?? ''));
  assert.ok(remove); remove.props.onClick(); h.render();
  assert.ok(!h.nodes('li').some(li => /notes\.txt/.test(h.text(li))));
});

test('bulk: duration rejection from the client is invalid, not retried', async () => {
  const h = ui('bulk', [{ ...photo, name: 'long.mp4', type: 'video/mp4' }]);
  h.respond(async () => ({ ok: false, stage: 'validation', message: 'Videos must be 20 seconds or less.' }));
  h.submit(); await settle(); h.render();
  assert.equal(h.nodes('button').find(b => /Retry failed/.test(h.text(b))).props.disabled, true);
  assert.equal(h.nodes('button')[0].props.disabled, true);
});

test('bulk: saved-but-unpublished file is not called a failed upload; retry names file and reuses the saved id', async () => {
  const h = ui('bulk');
  h.respond(async () => ({ ok: false, stage: 'publication', mediaId: 'saved', publication: 'not_confirmed', message: 'Publication not confirmed.' }));
  h.submit(); await settle(); h.render();
  const item = h.nodes('li')[0]; assert.match(h.text(item), /saved · publication not confirmed/i); assert.doesNotMatch(h.text(item), /· error/);
  assert.doesNotMatch(h.text(item), NOT_PUBLIC_CLAIM);
  const retry = h.nodes('button').find(b => /Retry publication/.test(h.text(b)));
  assert.match(retry.props['aria-label'], /wave\.jpg/);
  h.respond(async () => ({ ok: true, mediaId: 'saved', publication: 'published' })); retry.props.onClick(); await settle();
  assert.equal(h.calls[1][0].savedMediaId, 'saved'); assert.equal(h.calls[1][0].resumeFrom, undefined);
});

test('bulk: finalize failure retry resumes finalization for the saved id', async () => {
  const h = ui('bulk');
  h.respond(async () => ({ ok: false, stage: 'finalize', mediaId: 'saved', message: 'Could not finalize upload.' }));
  h.submit(); await settle(); h.render();
  h.nodes('button').find(b => /Retry failed/.test(h.text(b))).props.onClick(); await settle();
  assert.equal(h.calls[1][0].savedMediaId, 'saved'); assert.equal(h.calls[1][0].resumeFrom, 'finalize');
});

test('bulk: per-file stage text distinguishes publishing from uploading; completion summary is announced once', async () => {
  const h = ui('bulk'); let finish;
  h.respond(input => new Promise(r => { input.onStage?.('publishing'); finish = r; }));
  h.submit(); await settle(); h.render();
  assert.match(h.text(h.nodes('li')[0]), /publication pending/i); assert.doesNotMatch(h.text(h.nodes('li')[0]), /uploading/i);
  assert.doesNotMatch(h.text(h.nodes('li')[0]), NOT_PUBLIC_CLAIM);
  finish({ ok: true, mediaId: 'saved', publication: 'published' }); await settle(); h.render();
  const live = h.all().filter(n => n.props?.['aria-live']);
  assert.ok(live.some(n => /1 published/.test(h.text(n)) && /finished/i.test(h.text(n))));
});

test('bulk: file input and drop are guarded while the queue runs', async () => {
  const h = ui('bulk'); let finish;
  h.respond(() => new Promise(r => { finish = r; }));
  h.submit(); await settle(); h.render();
  assert.equal(h.fileInput().props.disabled, true);
  const target = { files: [{ ...photo, name: 'late.jpg' }], value: 'late.jpg' };
  h.fileInput().props.onChange({ target }); assert.equal(target.value, '');
  h.all().find(n => n.props?.onDrop).props.onDrop({ preventDefault() {}, dataTransfer: { files: [{ ...photo, name: 'dropped.jpg' }] } });
  h.render(); assert.equal(h.nodes('li').length, 1);
  finish({ ok: true, mediaId: 'saved', publication: 'private' }); await settle(); h.render();
  assert.notEqual(h.fileInput().props.disabled, true);
});

test('bulk: mixed outcomes keep distinct, truthful per-file states and retry the right saved ids', async () => {
  const names = ['pub.jpg', 'pubunknown.jpg', 'pubrejected.jpg', 'finunknown.jpg', 'finrejected.jpg', 'net.jpg', 'bad.txt'];
  const h = ui('bulk', names.map(name => ({ ...photo, name, type: name.endsWith('.txt') ? 'text/plain' : 'image/jpeg' })));
  const outcome = {
    'pub.jpg': { ok: true, mediaId: 'm-pub', publication: 'published' },
    'pubunknown.jpg': { ok: false, stage: 'publication', publication: 'unknown', mediaId: 'm-pu', message: 'Publication outcome unknown. This media may already be public.' },
    'pubrejected.jpg': { ok: false, stage: 'publication', publication: 'not_confirmed', mediaId: 'm-pr', message: 'Denied.' },
    'finunknown.jpg': { ok: false, stage: 'finalize', finalization: 'unknown', mediaId: 'm-fu', message: 'Finalization outcome unknown.' },
    'finrejected.jpg': { ok: false, stage: 'finalize', finalization: 'rejected', mediaId: 'm-fr', message: 'Could not finalize upload.' },
    'net.jpg': { ok: false, message: 'Storage upload failed.' },
  };
  h.respond(async input => outcome[input.file.name]);
  h.submit(); await settle(); await settle(); h.render();
  const row = name => h.text(h.nodes('li').find(li => h.text(li).startsWith(name)));
  assert.match(row('pub.jpg'), /published publicly/);
  assert.match(row('pubunknown.jpg'), /publication status unknown/i); assert.doesNotMatch(row('pubunknown.jpg'), NOT_PUBLIC_CLAIM);
  assert.match(row('pubrejected.jpg'), /publication not confirmed/i); assert.doesNotMatch(row('pubrejected.jpg'), NOT_PUBLIC_CLAIM);
  assert.match(row('finunknown.jpg'), /finalization unknown/i); assert.doesNotMatch(row('finunknown.jpg'), /not finalized/i);
  assert.match(row('finrejected.jpg'), /not finalized/i);
  assert.match(row('net.jpg'), /failed/); assert.match(row('bad.txt'), /not accepted/);
  // second round: finalize retry for finunknown is rejected → must stay unknown + reconciliation, never success
  outcome['finunknown.jpg'] = { ok: false, stage: 'finalize', finalization: 'rejected', mediaId: 'm-fu', message: 'Only uploading media can be finalized.' };
  for (const k of ['pubunknown.jpg', 'pubrejected.jpg', 'finrejected.jpg', 'net.jpg']) outcome[k] = { ok: false, message: 'Not started: device appears offline.', mediaId: outcome[k].mediaId };
  const before = h.calls.length;
  h.nodes('button').find(b => /Retry failed/.test(h.text(b))).props.onClick(); await settle(); await settle(); h.render();
  const sent = new Map(h.calls.slice(before).map(c => [c[0].file.name, c[0]]));
  assert.deepEqual([...sent.keys()].sort(), ['finrejected.jpg', 'finunknown.jpg', 'net.jpg', 'pubrejected.jpg', 'pubunknown.jpg']);
  assert.deepEqual([sent.get('pubunknown.jpg').savedMediaId, sent.get('pubunknown.jpg').resumeFrom], ['m-pu', undefined]);
  assert.deepEqual([sent.get('finunknown.jpg').savedMediaId, sent.get('finunknown.jpg').resumeFrom], ['m-fu', 'finalize']);
  assert.deepEqual([sent.get('finrejected.jpg').savedMediaId, sent.get('finrejected.jpg').resumeFrom], ['m-fr', 'finalize']);
  assert.equal(sent.get('net.jpg').savedMediaId, undefined);
  assert.match(row('finunknown.jpg'), /finalization unknown/i); assert.match(row('finunknown.jpg'), /reconciliation/i);
  assert.doesNotMatch(row('finunknown.jpg'), /not finalized|\bready\b|published/i); // \b: "already" is not a readiness claim
  // offline "not started" must not erase earlier uncertainty
  assert.match(row('pubunknown.jpg'), /publication status unknown/i);
  assert.match(row('finrejected.jpg'), /not finalized/i);
});

// ---------- c2: real upload client inside real components ----------
const pubBox = h => h.nodes('input').find(n => n.props.type === 'checkbox');
const setPublish = (h, checked) => { pubBox(h).props.onChange({ target: { checked } }); h.render(); };
const drain = async () => { for (let i = 0; i < 5; i++) await settle(); };

test('single+real client: uncertain publication, then unchecked retry sends no publication and keeps UNKNOWN', async () => {
  const real = await client({ publish: n => n === 1 ? 'throw' : 'ok' });
  const h = ui('single'); h.respond(input => real.upload(input));
  setPublish(h, true); h.submit(); await drain(); h.render();
  assert.equal(real.calls.publish, 1); assert.match(live(h), /publication status unknown/i);
  setPublish(h, false);
  assert.match(h.text(h.all().find(n => n.type === 'label' && JSON.stringify(n).includes('checkbox'))), /does not withdraw/i);
  assert.doesNotMatch(h.text(h.all().find(n => n.type === 'label' && JSON.stringify(n).includes('checkbox'))), /keeps the file private/i);
  h.submit(); await drain(); h.render();
  assert.equal(real.calls.publish, 1, 'unchecked retry must not publish');
  assert.equal(h.calls[1][0].savedMediaId, 'saved'); assert.equal(h.calls[1][0].submitForPublic, false);
  assert.match(live(h), /publication status unknown/i); assert.match(live(h), /not requested/i);
  assert.doesNotMatch(live(h), /privately|not public|upload(ed)? to private storage/i);
  setPublish(h, true); h.submit(); await drain(); h.render();
  assert.equal(real.calls.publish, 2); assert.match(live(h), /published publicly/i);
  assert.deepEqual([real.calls.prepare, real.calls.upload], [1, 1]);
});

for (const how of ['row', 'queue']) {
  test(`bulk+real client: unchecked ${how} retry of uncertain publication sends no publication`, async () => {
    const real = await client({ publish: n => n === 1 ? 'throw' : 'ok' });
    const h = ui('bulk'); h.respond(input => real.upload(input));
    setPublish(h, true); h.submit(); await drain(); h.render();
    assert.equal(real.calls.publish, 1); assert.match(h.text(h.nodes('li')[0]), /publication status unknown/i);
    setPublish(h, false);
    assert.match(h.text(h.all().find(n => n.type === 'label' && JSON.stringify(n).includes('checkbox'))), /does not withdraw/i);
    const retry = () => how === 'row'
      ? h.nodes('button').find(b => /Retry publication/.test(h.text(b))).props.onClick()
      : h.nodes('button').find(b => /Retry failed/.test(h.text(b))).props.onClick();
    retry(); await drain(); h.render();
    assert.equal(real.calls.publish, 1, 'unchecked retry must not publish');
    assert.equal(h.calls[1][0].savedMediaId, 'saved');
    assert.match(h.text(h.nodes('li')[0]), /publication status unknown/i); assert.match(h.text(h.nodes('li')[0]), /not requested/i);
    assert.doesNotMatch(h.text(h.nodes('li')[0]), /privately|not public/i);
    setPublish(h, true); retry(); await drain(); h.render();
    assert.equal(real.calls.publish, 2); assert.match(h.text(h.nodes('li')[0]), /published publicly/i);
    assert.deepEqual([real.calls.prepare, real.calls.upload], [1, 1]);
  });
}

for (const [label, first] of [
  ['publication unknown', { ok: false, stage: 'publication', publication: 'unknown', mediaId: 'saved-A', message: 'Publication outcome unknown.' }],
  ['finalization unknown', { ok: false, stage: 'finalize', finalization: 'unknown', mediaId: 'saved-A', message: 'Finalization outcome unknown.' }],
]) {
  test(`single: ${label} for A survives choosing B, B's own result, and re-choosing A`, async () => {
    const fileA = { ...photo, name: 'a.jpg' }, fileB = { ...photo, name: 'b.jpg' };
    const h = ui('single', [fileA]); h.respond(async () => first);
    h.submit(); await settle(); h.render();
    h.choose([fileB]); h.respond(async () => ({ ok: true, mediaId: 'saved-B', publication: 'private' }));
    h.submit(); await settle(); h.render();
    assert.equal(h.calls[1][0].file, fileB); assert.equal(h.calls[1][0].savedMediaId, undefined);
    const record = () => h.all().find(n => n.props?.['data-unresolved-media'] === 'saved-A');
    assert.ok(record(), 'A record retained after B succeeds');
    assert.match(h.text(record()), /a\.jpg/); assert.match(h.text(record()), /saved-A/); assert.match(h.text(record()), /unknown/i);
    assert.match(h.text(record()), /Media library/); assert.ok(JSON.stringify(record()).includes('/studio/media'));
    assert.doesNotMatch(h.text(record()), /privately|not public|recovered/i);
    assert.match(h.text(h.all().find(n => /Media id:/.test(h.text(n)) && n.type === 'p')), /saved-B/);
    // Same filename (even the same object) is not proof of identity: fresh upload, A record untouched.
    h.choose([fileA]); h.respond(async () => ({ ok: true, mediaId: 'saved-C', publication: 'private' }));
    h.submit(); await settle(); h.render();
    assert.equal(h.calls[2][0].savedMediaId, undefined); assert.equal(h.calls[2][0].resumeFrom, undefined);
    assert.ok(record()); assert.equal(h.all().filter(n => n.props?.['data-unresolved-media'] === 'saved-A').length, 1);
    assert.doesNotMatch(live(h), /recovered/i);
  });
}

test('single: negative control — no unresolved record when nothing was saved', async () => {
  const h = ui('single'); h.respond(async () => ({ ok: false, message: 'Storage upload failed.' }));
  h.submit(); await settle(); h.render(); h.choose([{ ...photo, name: 'b.jpg' }]);
  assert.equal(h.all().filter(n => n.props?.['data-unresolved-media']).length, 0);
});

// ---------- c3 ----------
test('single+real client: returned publication error -> unchecked retry -> B keeps A as may-be-public; affirmative retry publishes', async () => {
  const real = await client({ publish: n => n === 1 ? 'TypeError: fetch failed' : 'ok' });
  const fileA = { ...photo, name: 'a.jpg' };
  const h = ui('single', [fileA]); h.respond(input => real.upload(input));
  setPublish(h, true); h.submit(); await drain(); h.render();
  assert.match(live(h), /publication status unknown/i); assert.match(live(h), /may already be public/i);
  setPublish(h, false); h.submit(); await drain(); h.render();
  assert.equal(real.calls.publish, 1);
  assert.match(live(h), /publication status unknown/i); assert.match(live(h), /may already be public/i); assert.doesNotMatch(live(h), NOT_PUBLIC_CLAIM);
  h.choose([{ ...photo, name: 'b.jpg' }]);
  const record = h.all().find(n => n.props?.['data-unresolved-media'] === 'saved');
  assert.ok(record); assert.match(h.text(record), /may already be public/i); assert.doesNotMatch(h.text(record), NOT_PUBLIC_CLAIM);
  // Affirmative positive on a fresh form with the same returned error first.
  const real2 = await client({ publish: n => n === 1 ? 'TypeError: fetch failed' : 'ok' });
  const h2 = ui('single'); h2.respond(input => real2.upload(input));
  setPublish(h2, true); h2.submit(); await drain(); h2.render(); h2.submit(); await drain(); h2.render();
  assert.equal(real2.calls.publish, 2); assert.match(live(h2), /published publicly/i);
  assert.deepEqual([real2.calls.prepare, real2.calls.upload], [1, 1]);
});

test('bulk+real client: returned publication error is unknown and survives an unchecked queue retry', async () => {
  const real = await client({ publish: n => n === 1 ? 'TypeError: fetch failed' : 'ok' });
  const h = ui('bulk'); h.respond(input => real.upload(input));
  setPublish(h, true); h.submit(); await drain(); h.render();
  assert.match(h.text(h.nodes('li')[0]), /publication status unknown/i);
  setPublish(h, false); h.nodes('button').find(b => /Retry failed/.test(h.text(b))).props.onClick(); await drain(); h.render();
  assert.equal(real.calls.publish, 1); assert.match(h.text(h.nodes('li')[0]), /publication status unknown/i);
  assert.doesNotMatch(h.text(h.nodes('li')[0]), NOT_PUBLIC_CLAIM);
});

for (const first of [
  { ok: false, stage: 'publication', publication: 'unknown', mediaId: 'saved-A', message: 'Publication outcome unknown.' },
  { ok: false, stage: 'finalize', finalization: 'unknown', mediaId: 'saved-A', message: 'Finalization outcome unknown.' },
]) {
  test(`recovery copy is honest about library limits (${first.stage})`, async () => {
    const h = ui('single', [{ ...photo, name: 'a.jpg' }]); h.respond(async () => first);
    h.submit(); await settle(); h.render();
    assert.doesNotMatch(live(h), OVERPROMISE);
    h.choose([{ ...photo, name: 'b.jpg' }]);
    const record = h.text(h.all().find(n => n.props?.['data-unresolved-media'] === 'saved-A'));
    assert.doesNotMatch(record, OVERPROMISE);
    assert.match(record, /does not show media ids/i); assert.match(record, /100 most recent/i); assert.match(record, /cannot confirm/i);
    const b = ui('bulk'); b.respond(async () => first); b.submit(); await settle(); b.render();
    assert.doesNotMatch(b.text(b.nodes('li')[0]), OVERPROMISE);
  });
}

test('drop context: successful B does not auto-navigate away while unresolved A remains', async () => {
  const h = ui('single', [{ ...photo, name: 'a.jpg' }], { surfDropId: 'drop-1' });
  h.respond(async () => ({ ok: false, stage: 'publication', publication: 'unknown', mediaId: 'saved-A', message: 'Publication outcome unknown.' }));
  h.submit(); await settle(); h.render();
  h.choose([{ ...photo, name: 'b.jpg' }]); h.respond(async () => ({ ok: true, mediaId: 'saved-B', publication: 'private' }));
  h.submit(); await settle(); h.render();
  assert.deepEqual(h.pushes, []);
  assert.ok(h.all().find(n => n.props?.['data-unresolved-media'] === 'saved-A'));
  assert.match(live(h), /not (leaving|returning)/i);
  assert.ok(h.nodes('a').some(a => a.props.href === '/studio/drops/drop-1'));
});

test('drop context positive: success with no unresolved entries still returns to the drop', async () => {
  const h = ui('single', [photo], { surfDropId: 'drop-1' });
  h.submit(); await settle(); h.render();
  assert.deepEqual(h.pushes, ['/studio/drops/drop-1']);
});

// ---------- integration: optional capture time (lane 2) x upload outcomes (lane 6) ----------
const UNKNOWN_TIME = { capture_taken_local: '' };
const timeInput = h => h.nodes('input').find(n => n.props.type === 'time');

test('composed single+real client: blank time, uncertain publication, unchecked retry sends nothing, checked retry publishes', async () => {
  const real = await client({ publish: n => n === 1 ? 'throw' : 'ok' });
  const h = ui('single', [photo], {}, UNKNOWN_TIME); h.respond(input => real.upload(input));
  assert.ok(!timeInput(h).props.required, 'capture time stays optional');
  setPublish(h, true); h.submit(); await drain(); h.render();
  assert.equal(real.calls.publish, 1); assert.match(live(h), /publication status unknown/i);
  setPublish(h, false); h.submit(); await drain(); h.render();
  assert.equal(real.calls.publish, 1, 'unchecked retry must not publish');
  assert.match(live(h), /publication status unknown/i);
  setPublish(h, true); h.submit(); await drain(); h.render();
  assert.equal(real.calls.publish, 2); assert.match(live(h), /published publicly/i);
  assert.deepEqual([real.calls.prepare, real.calls.upload], [1, 1], 'no reupload');
  assert.ok(h.calls.length === 3 && h.calls.every(([input]) => input.captureTakenLocal === ''), 'unknown time is never filled in');
  assert.deepEqual(h.calls.map(([input]) => input.savedMediaId ?? null), [null, 'saved', 'saved']);
});

test('composed single negative control: missing capture date blocks before any upload, even with publish checked', async () => {
  const h = ui('single', [photo], {}, { ...UNKNOWN_TIME, capture_local_date: '' });
  setPublish(h, true); h.submit(); await drain(); h.render();
  assert.equal(h.calls.length, 0);
  assert.doesNotMatch(live(h), /publication status unknown|published publicly/i);
});

for (const how of ['row', 'queue']) {
  test(`composed bulk+real client: blank default time, unchecked ${how} retry sends nothing, checked retry publishes`, async () => {
    const real = await client({ publish: n => n === 1 ? 'throw' : 'ok' });
    const h = ui('bulk'); h.respond(input => real.upload(input));
    assert.equal(timeInput(h).props.value, '', 'bulk time defaults to unknown, not a fabricated time');
    setPublish(h, true); h.submit(); await drain(); h.render();
    assert.match(h.text(h.nodes('li')[0]), /publication status unknown/i);
    setPublish(h, false);
    const retry = () => how === 'row'
      ? h.nodes('button').find(b => /Retry publication/.test(h.text(b))).props.onClick()
      : h.nodes('button').find(b => /Retry failed/.test(h.text(b))).props.onClick();
    retry(); await drain(); h.render();
    assert.equal(real.calls.publish, 1, 'unchecked retry must not publish');
    setPublish(h, true); retry(); await drain(); h.render();
    assert.equal(real.calls.publish, 2); assert.match(h.text(h.nodes('li')[0]), /published publicly/i);
    assert.deepEqual([real.calls.prepare, real.calls.upload], [1, 1], 'no reupload');
    assert.ok(h.calls.length === 3 && h.calls.every(([input]) => input.captureTakenLocal === ''), 'unknown time is never filled in');
  });
}

test('composed drop context: blank time, unresolved A blocks auto-return after B succeeds', async () => {
  const h = ui('single', [{ ...photo, name: 'a.jpg' }], { surfDropId: 'drop-1' }, UNKNOWN_TIME);
  h.respond(async () => ({ ok: false, stage: 'publication', publication: 'unknown', mediaId: 'saved-A', message: 'Publication outcome unknown.' }));
  h.submit(); await settle(); h.render();
  h.choose([{ ...photo, name: 'b.jpg' }]); h.respond(async () => ({ ok: true, mediaId: 'saved-B', publication: 'private' }));
  h.submit(); await settle(); h.render();
  assert.deepEqual(h.pushes, []);
  assert.ok(h.all().find(n => n.props?.['data-unresolved-media'] === 'saved-A'));
  assert.ok(h.nodes('a').some(a => a.props.href === '/studio/drops/drop-1'));
  assert.ok(h.calls.every(([input]) => input.captureTakenLocal === '' && input.surfDropId === 'drop-1'));
});

test('composed drop context positive: blank time with nothing unresolved returns to the drop', async () => {
  const h = ui('single', [photo], { surfDropId: 'drop-1' }, UNKNOWN_TIME);
  h.submit(); await settle(); h.render();
  assert.deepEqual(h.pushes, ['/studio/drops/drop-1']);
  assert.equal(h.calls[0][0].captureTakenLocal, '');
});

// ---------- HERO-43: definite stored-duration refusals in both Studio forms ----------
const LONG = { name: 'long.mp4', type: 'video/mp4', size: 100 };
const TOO_LONG_FINALIZE = { ok: false, mediaId: 'saved', rejection: 'video_duration', message: 'Videos must be 20 seconds or less. The stored file is longer, so it was not made ready or published.' };
const TOO_LONG_PUBLISH = { ok: false, mediaId: 'saved', rejection: 'video_duration', message: 'Not published. BeachHero measured the stored video and it is longer than 20 seconds, so it stays private and was not made public.' };
const STORE_UNREADABLE = { ok: false, mediaId: 'saved', message: 'BeachHero could not read the stored video back to check its length, so nothing changed. Try again in a moment; the file will not be uploaded again.' };
const REFUSED_PUB = { ok: false, stage: 'publication', mediaId: 'saved', publication: 'not_confirmed', refusal: 'video_duration', message: TOO_LONG_PUBLISH.message };
const REFUSED_FIN = { ok: false, stage: 'validation', finalization: 'rejected', refusal: 'video_duration', message: TOO_LONG_FINALIZE.message };
const UNKNOWN_PUB = { ok: false, stage: 'publication', mediaId: 'saved', publication: 'unknown', message: 'Publication outcome unknown. This media may already be public.' };

test('HERO-43 client: typed finalize refusal is definite, never published, one upload only', async () => {
  const h = await client({ finalize: () => TOO_LONG_FINALIZE });
  const r = await h.upload({ ...base, submitForPublic: true });
  assert.equal(r.ok, false); assert.equal(r.refusal, 'video_duration'); assert.equal(r.stage, 'validation'); assert.equal(r.finalization, 'rejected');
  assert.deepEqual([h.calls.prepare, h.calls.upload, h.calls.finalize, h.calls.publish], [1, 1, 1, 0]);
});

test('HERO-43 client: typed publication refusal keeps the server copy and is not an unknown outcome', async () => {
  const h = await client({ publish: () => TOO_LONG_PUBLISH });
  const r = await h.upload({ ...base, savedMediaId: 'saved', submitForPublic: true });
  assert.equal(r.refusal, 'video_duration'); assert.equal(r.publication, 'not_confirmed'); assert.equal(r.mediaId, 'saved');
  assert.match(r.message, /stays private/); assert.doesNotMatch(r.message, /may already be public|not made ready/i);
});

test('HERO-43 client: already-public answer is a confirmed existing publication', async () => {
  const h = await client({ publish: () => ({ ok: true, mediaId: 'saved', alreadyPublic: true, message: 'Already published publicly. Nothing changed.' }) });
  const r = await h.upload({ ...base, savedMediaId: 'saved', submitForPublic: true });
  assert.equal(r.ok, true); assert.equal(r.publication, 'published'); assert.equal(r.alreadyPublic, true);
  const fresh = await (await client()).upload({ ...base, submitForPublic: true });
  assert.equal(fresh.alreadyPublic, undefined);
});

test('HERO-43 client: transient read-back failure keeps the saved id; retry finalizes without a second upload', async () => {
  const h = await client({ finalize: n => n === 1 ? STORE_UNREADABLE : 'ok' });
  const first = await h.upload({ ...base, submitForPublic: true });
  assert.equal(first.refusal, undefined); assert.equal(first.stage, 'finalize'); assert.equal(first.mediaId, 'saved');
  const retry = await h.upload({ ...base, submitForPublic: true, savedMediaId: 'saved', resumeFrom: 'finalize' });
  assert.equal(retry.ok, true);
  assert.deepEqual([h.calls.prepare, h.calls.upload, h.calls.finalize, h.calls.publish], [1, 1, 2, 1]);
});

const MAY_BE_PUBLIC = /may already be public|status unknown/i;
const checkbox = h => h.nodes('input').find(n => n.props.type === 'checkbox');

test('HERO-43 single: confirmed private overlong clip clears stale uncertainty, ends retries, asks for a replacement', async () => {
  const h = ui('single', [LONG]);
  checkbox(h).props.onChange({ target: { checked: true } }); h.render();
  h.respond(async () => UNKNOWN_PUB); h.submit(); await settle(); h.render();
  assert.match(live(h), MAY_BE_PUBLIC); // stale uncertainty exists first
  h.respond(async () => REFUSED_PUB); h.submit(); await settle(); h.render();
  assert.equal(h.calls[1][0].savedMediaId, 'saved');
  assert.doesNotMatch(live(h), MAY_BE_PUBLIC);
  assert.match(live(h), /stays private/); assert.match(live(h), /20 seconds or less/); assert.match(live(h), /new file/);
  assert.equal(h.fileInput().props['aria-invalid'], true);
  const button = h.nodes('button')[0];
  assert.equal(button.props.disabled, true); assert.match(h.text(button), /Choose a clip of 20 seconds or less/);
  assert.doesNotMatch(h.text(button), /Retry/);
  assert.ok(!h.all().some(n => /Check status/i.test(h.text(n)) && n.type === 'button'), 'no saved-file status/retry controls remain');
  // Same file still in the input: repeated submits send nothing.
  h.submit(); await settle(); h.submit(); await settle();
  assert.equal(h.calls.length, 2);
  // A replacement clip uploads fresh, never against the refused saved id.
  const short = { ...LONG, name: 'short.mp4' }; h.choose([short]);
  assert.notEqual(h.nodes('button')[0].props.disabled, true);
  h.respond(async () => ({ ok: true, mediaId: 'new', publication: 'published' })); h.submit(); await settle();
  assert.equal(h.calls.length, 3); assert.equal(h.calls[2][0].file, short); assert.equal(h.calls[2][0].savedMediaId, undefined);
});

test('HERO-43 single: finalize refusal never re-uploads the same file', async () => {
  const h = ui('single', [LONG]);
  h.respond(async () => REFUSED_FIN); h.submit(); await settle(); h.render();
  assert.match(live(h), /20 seconds or less/); assert.match(live(h), /will not be retried or uploaded again/);
  assert.equal(h.nodes('button')[0].props.disabled, true);
  h.submit(); await settle(); h.setChosen([]); h.submit(); await settle();
  assert.equal(h.calls.length, 1, 'no second upload of the refused file, from the input or a retry copy');
});

test('HERO-43 single: already public confirms the existing publication', async () => {
  const h = ui('single', [LONG]);
  checkbox(h).props.onChange({ target: { checked: true } }); h.render();
  h.respond(async () => UNKNOWN_PUB); h.submit(); await settle(); h.render();
  h.respond(async () => ({ ok: true, mediaId: 'saved', publication: 'published', alreadyPublic: true })); h.submit(); await settle(); h.render();
  assert.match(live(h), /Already public: this saved file was published earlier, so nothing changed/);
  assert.doesNotMatch(live(h), /Uploaded and published/); assert.doesNotMatch(live(h), MAY_BE_PUBLIC);
});

test('HERO-43 single: transient read-back failure keeps the saved id and retries it in place', async () => {
  const h = ui('single', [LONG]);
  h.respond(async () => ({ ok: false, stage: 'finalize', finalization: 'unknown', mediaId: 'saved', message: STORE_UNREADABLE.message }));
  h.submit(); await settle(); h.render();
  assert.notEqual(h.nodes('button')[0].props.disabled, true); assert.match(h.text(h.nodes('button')[0]), /Retry finalizing/);
  h.respond(async () => ({ ok: true, mediaId: 'saved', publication: 'private' })); h.submit(); await settle();
  assert.equal(h.calls[1][0].savedMediaId, 'saved'); assert.equal(h.calls[1][0].resumeFrom, 'finalize');
});

test('single: help copy no longer says the server skips video length', () => {
  const h = ui('single');
  const help = describedBy(h, h.fileInput());
  assert.doesNotMatch(help, /server does not verify|browser checks only/i);
  assert.match(help, /measures the stored video again before it is ready or published/);
});

test('bulk: help copy no longer says the server skips video length', () => {
  const h = ui('bulk');
  const help = describedBy(h, h.fileInput());
  assert.doesNotMatch(help, /server does not verify|browser checks only/i);
  assert.match(help, /measures each stored video again before it is ready or published/);
});

const retryFailed = h => h.nodes('button').find(b => /Retry failed/.test(h.text(b)));

test('HERO-43 bulk: confirmed private overlong clip clears stale uncertainty, ends retries, asks for a replacement', async () => {
  const h = ui('bulk', [LONG]);
  h.respond(async () => UNKNOWN_PUB); h.submit(); await settle(); h.render();
  assert.match(h.text(h.nodes('li')[0]), MAY_BE_PUBLIC);
  h.respond(async () => REFUSED_PUB); retryFailed(h).props.onClick(); await settle(); h.render();
  assert.equal(h.calls.length, 2); assert.equal(h.calls[1][0].savedMediaId, 'saved');
  const item = h.nodes('li')[0];
  assert.match(h.text(item), /saved privately · not published/); assert.match(h.text(item), /replace with a shorter clip/);
  assert.doesNotMatch(h.text(item), MAY_BE_PUBLIC); assert.match(h.text(item), /saved/);
  assert.ok(!h.nodes('button').some(b => /Retry publication|Check file and retry/.test(h.text(b))), 'no per-item retry');
  assert.equal(retryFailed(h).props.disabled, true); assert.equal(h.nodes('button')[0].props.disabled, true);
  const sent = h.calls.length;
  h.submit(); await settle(); retryFailed(h).props.onClick(); await settle();
  assert.equal(h.calls.length, sent, 'refused item is never dispatched again');
  assert.ok(h.nodes('button').some(b => /Remove/.test(h.text(b)) && /long\.mp4/.test(b.props['aria-label'] ?? '')));
});

test('HERO-43 bulk: finalize refusal is terminal and never re-uploaded', async () => {
  const h = ui('bulk', [LONG]);
  h.respond(async () => REFUSED_FIN); h.submit(); await settle(); h.render();
  assert.match(h.text(h.nodes('li')[0]), /not accepted \(over 20 seconds or unverifiable\)/);
  assert.match(live(h), /1 refused as over 20 seconds/);
  h.submit(); await settle(); retryFailed(h).props.onClick(); await settle();
  assert.equal(h.calls.length, 1);
});

test('HERO-43 bulk: already public confirms the existing publication', async () => {
  const h = ui('bulk', [LONG]);
  h.respond(async () => UNKNOWN_PUB); h.submit(); await settle(); h.render();
  h.respond(async () => ({ ok: true, mediaId: 'saved', publication: 'published', alreadyPublic: true }));
  retryFailed(h).props.onClick(); await settle(); h.render();
  const item = h.text(h.nodes('li')[0]);
  assert.match(item, /already public · published earlier/); assert.match(item, /nothing changed/); assert.doesNotMatch(item, MAY_BE_PUBLIC);
});

test('HERO-43 bulk: transient read-back failure keeps the saved id and retries it in place', async () => {
  const h = ui('bulk', [LONG]);
  h.respond(async () => ({ ok: false, stage: 'finalize', finalization: 'unknown', mediaId: 'saved', message: STORE_UNREADABLE.message }));
  h.submit(); await settle(); h.render();
  h.respond(async () => ({ ok: true, mediaId: 'saved', publication: 'private' }));
  retryFailed(h).props.onClick(); await settle();
  assert.equal(h.calls[1][0].savedMediaId, 'saved'); assert.equal(h.calls[1][0].resumeFrom, 'finalize');
});

test('HERO-43 single: re-choosing the same refused clip sends nothing; a re-exported clip uploads', async () => {
  const h = ui('single', [LONG]);
  h.respond(async () => REFUSED_FIN); h.submit(); await settle(); h.render();
  const again = { ...LONG }; h.choose([again]); // a new File object for the same clip
  assert.equal(h.nodes('button')[0].props.disabled, true);
  assert.match(live(h), /already refused this exact clip/);
  h.submit(); await settle(); h.setChosen([]); h.submit(); await settle();
  assert.equal(h.calls.length, 1, 'same refused clip is never uploaded again');
  const trimmed = { ...LONG, size: 60 }; h.choose([trimmed]);
  assert.notEqual(h.nodes('button')[0].props.disabled, true);
  h.respond(async () => ({ ok: true, mediaId: 'new', publication: 'private' })); h.submit(); await settle();
  assert.equal(h.calls.length, 2); assert.equal(h.calls[1][0].file, trimmed); assert.equal(h.calls[1][0].savedMediaId, undefined);
});

test('HERO-43 bulk: re-adding the same refused clip lists it as refused and never dispatches it', async () => {
  const h = ui('bulk', [LONG]);
  h.respond(async () => REFUSED_FIN); h.submit(); await settle(); h.render();
  assert.equal(h.calls.length, 1);
  h.choose([{ ...LONG }]); // same clip, new File object, new queue item
  const items = h.nodes('li'); assert.equal(items.length, 2);
  assert.match(h.text(items[1]), /already refused this exact clip/); assert.match(h.text(items[1]), /replace with a shorter clip/);
  h.submit(); await settle(); retryFailed(h).props.onClick(); await settle();
  assert.equal(h.calls.length, 1, 'no second dispatch of the refused clip');
  const trimmed = { ...LONG, size: 60 }; h.choose([trimmed]);
  h.respond(async () => ({ ok: true, mediaId: 'new', publication: 'private' })); h.submit(); await settle();
  assert.equal(h.calls.length, 2); assert.equal(h.calls[1][0].file, trimmed);
});

test('HERO-43 bulk: mixed batch summary counts an already-public clip separately from a new publication', async () => {
  const a = { ...LONG, name: 'a.mp4' }, b = { ...LONG, name: 'b.mp4' }, c = { ...photo, name: 'c.jpg' };
  const h = ui('bulk', [a, b, c]);
  h.respond(async input => input.file === c ? { ok: true, mediaId: 'c', publication: 'private' } : { ...UNKNOWN_PUB, mediaId: input.file.name });
  h.submit(); await settle(); h.render();
  h.respond(async input => input.file === a
    ? { ok: true, mediaId: 'a.mp4', publication: 'published', alreadyPublic: true }
    : { ok: true, mediaId: 'b.mp4', publication: 'published' });
  retryFailed(h).props.onClick(); await settle(); h.render();
  assert.deepEqual(h.calls.slice(3).map(([i]) => i.savedMediaId).sort(), ['a.mp4', 'b.mp4']);
  const summary = live(h);
  assert.match(summary, /Queue finished: 1 published, 1 already public \(published earlier, nothing changed\), 0 private-only uploads completed, 0 need retry, /);
  const texts = h.nodes('li').map(h.text);
  assert.match(texts[0], /already public · published earlier/); assert.match(texts[1], /published publicly/);
});

test('HERO-80 bulk: summary and rows agree when the length check stops after files were saved privately', async () => {
  const a = { ...LONG, name: 'a.mp4' }, b = { ...LONG, name: 'b.mp4' }, c = { ...photo, name: 'c.jpg' };
  const h = ui('bulk', [a, b, c]);
  h.respond(async input => input.file === a ? { ...STOPPED_PUB, mediaId: 'a' }
    : input.file === b ? { ...STOPPED_FIN, mediaId: 'b' }
    : { ok: true, mediaId: 'c', publication: 'private' });
  h.submit(); await settle(); h.render();
  const rows = h.nodes('li').map(h.text);
  assert.match(rows[0], /saved privately · not published \(length check stopped\) · retry without re-upload/);
  assert.match(rows[1], /saved privately · not ready \(length check stopped\) · retry without re-upload/);
  assert.match(rows[2], /saved privately/);
  const summary = live(h);
  assert.match(summary, /Queue finished: 0 published, 1 private-only upload completed, 2 need retry \(2 already saved privately; length check stopped, retry without re-upload\), 0 not accepted\./);
  assert.doesNotMatch(summary, /\b0 saved privately/, 'never says nothing was saved while rows say saved privately');
  // An outage that is not a length-check stop keeps the plain retry count.
  const g = ui('bulk', [a]);
  g.respond(async () => ({ ...UNKNOWN_PUB, mediaId: 'a' })); g.submit(); await settle(); g.render();
  assert.match(live(g), /0 private-only uploads completed, 1 need retry, 0 not accepted/);
  assert.doesNotMatch(live(g), /length check stopped/);
  // Retrying the stopped files clears the stopped sub-count.
  h.respond(async input => ({ ok: true, mediaId: input.savedMediaId, publication: input.savedMediaId === 'a' ? 'published' : 'private' }));
  retryFailed(h).props.onClick(); await settle(); h.render();
  assert.deepEqual(h.calls.slice(3).map(([i]) => i.savedMediaId).sort(), ['a', 'b']);
  assert.match(live(h), /Queue finished: 1 published, 1 private-only upload completed, 0 need retry, 0 not accepted\./);
});

test('HERO-80 bulk: a clip saved privately awaiting publication is not counted with completed private-only uploads', async () => {
  const pend = { ...LONG, name: 'pend.mp4' }, lost = { ...LONG, name: 'lost.mp4' }, only = { ...photo, name: 'only.jpg' };
  const h = ui('bulk', [pend, lost, only]);
  h.respond(async input => input.file === pend ? { ...STOPPED_PUB, mediaId: 'pend' }
    : input.file === lost ? { ...UNKNOWN_PUB, mediaId: 'lost' }
    : { ok: true, mediaId: 'only', publication: 'private' });
  h.submit(); await settle(); h.render();
  const rows = h.nodes('li').map(h.text);
  assert.match(rows[0], /saved privately · not published \(length check stopped\) · retry without re-upload/);
  assert.match(rows[1], /saved · publication status unknown \(may already be public\)/);
  assert.match(rows[2], /saved privately/); assert.doesNotMatch(rows[2], /publication|retry/);
  const summary = live(h);
  assert.match(summary, /Queue finished: 0 published, 1 private-only upload completed, 2 need retry \(1 already saved privately; length check stopped, retry without re-upload\), 0 not accepted/);
  assert.doesNotMatch(summary, /ready privately|\b[0-9]+ saved privately/, 'no count that a pending-publication row also fits');
  // Completing the pending publications moves them to published; the private-only count is unchanged.
  h.respond(async input => ({ ok: true, mediaId: input.savedMediaId, publication: 'published' }));
  retryFailed(h).props.onClick(); await settle(); h.render();
  assert.deepEqual(h.calls.slice(3).map(([i]) => i.savedMediaId).sort(), ['lost', 'pend']);
  assert.match(live(h), /Queue finished: 2 published, 0 private-only uploads completed, 0 need retry, 0 not accepted\./);
  const after = h.nodes('li').map(h.text);
  assert.match(after[0], /published publicly/); assert.match(after[1], /published publicly/); assert.match(after[2], /saved privately/);
});

test('upload a11y suite is registered in both offline commands', () => {
  const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts;
  for (const name of ['smoke', 'test:mvp-integration']) assert.equal(scripts[name].split(/\s+/).filter(a => a === 'scripts/upload-accessibility.test.mjs').length, 1);
});

// ---------- HERO-80: duration verification stopped before finalize/publish ----------
const STOP_FINALIZE = { ok: false, mediaId: 'saved', stopped: 'duration_verification', message: 'The stored video changed while BeachHero was checking it, so nothing changed. Try again in a moment.' };
const STOP_PUBLISH = { ok: false, mediaId: 'saved', stopped: 'duration_verification', message: 'BeachHero could not confirm the stored video\'s length for this exact file, so nothing changed. Try again in a moment.' };
const STOPPED_FIN = { ok: false, stage: 'finalize', finalization: 'not_finalized', stopped: 'duration_verification', mediaId: 'saved', message: 'Saved privately but not ready yet. The stored video changed while BeachHero was checking it, so nothing changed. Try again in a moment. Retrying uses the same saved file; it will not be uploaded again.' };
const STOPPED_PUB = { ok: false, stage: 'publication', publication: 'not_confirmed', stopped: 'duration_verification', mediaId: 'saved', message: 'Saved privately and not published. BeachHero could not confirm the stored video\'s length for this exact file, so nothing changed. Try again in a moment. Retrying uses the same saved file; it will not be uploaded again.' };
const UNKNOWN_FIN = { ok: false, stage: 'finalize', finalization: 'unknown', mediaId: 'saved', message: 'Finalization outcome unknown (no response).' };
const MAY_HAVE_FINALIZED = /may or may not have been finalized|finalization (status is )?unknown|may already have completed/i;

test('HERO-80 client: stopped finalize check is a definite "not finalized" with the saved id, never unknown or refused', async () => {
  const h = await client({ finalize: n => n === 1 ? STOP_FINALIZE : 'ok' });
  const r = await h.upload({ ...base, submitForPublic: true });
  assert.equal(r.ok, false); assert.equal(r.stage, 'finalize'); assert.equal(r.finalization, 'not_finalized');
  assert.equal(r.stopped, 'duration_verification'); assert.equal(r.refusal, undefined); assert.equal(r.mediaId, 'saved');
  assert.match(r.message, /^Saved privately but not ready yet\. The stored video changed/);
  assert.match(r.message, /will not be uploaded again/); assert.doesNotMatch(r.message, MAY_HAVE_FINALIZED);
  const retry = await h.upload({ ...base, submitForPublic: true, savedMediaId: 'saved', resumeFrom: 'finalize' });
  assert.equal(retry.ok, true);
  assert.deepEqual([h.calls.prepare, h.calls.upload, h.calls.finalize, h.calls.publish], [1, 1, 2, 1]);
});

test('HERO-80 client: stopped publication check is "not published", not "may already be public"', async () => {
  const h = await client({ publish: n => n === 1 ? STOP_PUBLISH : 'ok' });
  const r = await h.upload({ ...base, savedMediaId: 'saved', submitForPublic: true });
  assert.equal(r.stage, 'publication'); assert.equal(r.publication, 'not_confirmed'); assert.equal(r.stopped, 'duration_verification');
  assert.equal(r.refusal, undefined); assert.equal(r.mediaId, 'saved');
  assert.match(r.message, /^Saved privately and not published\./); assert.doesNotMatch(r.message, MAY_BE_PUBLIC);
  assert.equal((r.message.match(/will not be uploaded again/g) ?? []).length, 1);
  const unreadable = await (await client({ publish: () => ({ ...STORE_UNREADABLE, stopped: 'duration_verification' }) }))
    .upload({ ...base, savedMediaId: 'saved', submitForPublic: true });
  assert.equal((unreadable.message.match(/will not be uploaded again/g) ?? []).length, 1, 'server retry copy is not repeated');
  const retry = await h.upload({ ...base, savedMediaId: 'saved', submitForPublic: true });
  assert.equal(retry.ok, true); assert.equal(h.calls.upload, 0);
});

test('HERO-80 client: an untyped failure still reads as unknown (no false certainty)', async () => {
  const r = await (await client({ publish: () => ({ ok: false, mediaId: 'saved', message: 'fetch failed' }) }))
    .upload({ ...base, savedMediaId: 'saved', submitForPublic: true });
  assert.equal(r.publication, 'unknown'); assert.equal(r.stopped, undefined);
});

test('HERO-80 single: stopped publication check clears stale "may already be public" and keeps retry in place', async () => {
  const h = ui('single', [LONG]);
  checkbox(h).props.onChange({ target: { checked: true } }); h.render();
  h.respond(async () => UNKNOWN_PUB); h.submit(); await settle(); h.render();
  assert.match(live(h), MAY_BE_PUBLIC);
  h.respond(async () => STOPPED_PUB); h.submit(); await settle(); h.render();
  assert.equal(h.calls[1][0].savedMediaId, 'saved');
  assert.doesNotMatch(live(h), MAY_BE_PUBLIC);
  assert.match(live(h), /Saved privately and not published\./); assert.match(live(h), /will not be uploaded again/);
  assert.doesNotMatch(live(h), /File saved; publication not confirmed/);
  const button = h.nodes('button')[0];
  assert.notEqual(button.props.disabled, true); assert.match(h.text(button), /Retry publication for saved media/);
  h.respond(async () => ({ ok: true, mediaId: 'saved', publication: 'published' })); h.submit(); await settle();
  assert.equal(h.calls.length, 3); assert.equal(h.calls[2][0].savedMediaId, 'saved'); assert.equal(h.calls[2][0].resumeFrom, undefined); // publish-only retry
});

test('HERO-80 single: stopped finalize check clears stale finalize uncertainty and retries finalizing in place', async () => {
  const h = ui('single', [LONG]);
  h.respond(async () => UNKNOWN_FIN); h.submit(); await settle(); h.render();
  assert.match(live(h), MAY_HAVE_FINALIZED);
  h.respond(async () => STOPPED_FIN); h.submit(); await settle(); h.render();
  assert.doesNotMatch(live(h), MAY_HAVE_FINALIZED);
  assert.match(live(h), /Saved privately but not ready yet\./);
  assert.notEqual(h.fileInput().props['aria-invalid'], true, 'a stopped check is not a file error');
  assert.match(h.text(h.nodes('button')[0]), /Retry finalizing saved file/);
  h.respond(async () => ({ ok: true, mediaId: 'saved', publication: 'private' })); h.submit(); await settle();
  assert.equal(h.calls[2][0].savedMediaId, 'saved'); assert.equal(h.calls[2][0].resumeFrom, 'finalize');
});

test('HERO-80 bulk: stopped publication check clears stale uncertainty and stays retryable without re-upload', async () => {
  const h = ui('bulk', [LONG]);
  h.respond(async () => UNKNOWN_PUB); h.submit(); await settle(); h.render();
  assert.match(h.text(h.nodes('li')[0]), MAY_BE_PUBLIC);
  h.respond(async () => STOPPED_PUB); retryFailed(h).props.onClick(); await settle(); h.render();
  const item = h.text(h.nodes('li')[0]);
  assert.match(item, /saved privately · not published \(length check stopped\) · retry without re-upload/);
  assert.match(item, /Saved privately and not published\./);
  assert.doesNotMatch(item, MAY_BE_PUBLIC); assert.doesNotMatch(item, /replace with a shorter clip/);
  assert.ok(h.nodes('button').some(b => /Retry publication/.test(h.text(b))), 'per-item saved retry remains');
  assert.notEqual(retryFailed(h).props.disabled, true);
  h.respond(async () => ({ ok: true, mediaId: 'saved', publication: 'published' })); retryFailed(h).props.onClick(); await settle(); h.render();
  assert.equal(h.calls[2][0].savedMediaId, 'saved'); assert.equal(h.calls[2][0].resumeFrom, undefined); // publish-only retry
  assert.match(h.text(h.nodes('li')[0]), /published publicly/);
});

test('HERO-80 bulk: stopped finalize check reads "not ready", not unknown, and retries finalizing in place', async () => {
  const h = ui('bulk', [LONG]);
  h.respond(async () => UNKNOWN_FIN); h.submit(); await settle(); h.render();
  assert.match(h.text(h.nodes('li')[0]), /finalization unknown/);
  h.respond(async () => STOPPED_FIN); retryFailed(h).props.onClick(); await settle(); h.render();
  const item = h.text(h.nodes('li')[0]);
  assert.match(item, /saved privately · not ready \(length check stopped\) · retry without re-upload/);
  assert.doesNotMatch(item, MAY_HAVE_FINALIZED);
  assert.ok(h.nodes('button').some(b => /Retry finalizing/.test(h.text(b))));
  h.respond(async () => ({ ok: true, mediaId: 'saved', publication: 'private' })); retryFailed(h).props.onClick(); await settle();
  assert.equal(h.calls[2][0].savedMediaId, 'saved'); assert.equal(h.calls[2][0].resumeFrom, 'finalize');
});
