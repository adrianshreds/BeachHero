import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

// Actual TSX and local helpers; deterministic hook state and synthetic DOM/events.
// This exercises caller behavior, not browser hydration, real uploads or Auth/RLS.
const root = fileURLToPath(new URL('../src/', import.meta.url));
const beach = { id: 'beach', name: 'Beach', timezone: 'UTC' };
const file = { name: 'synthetic.jpg', type: 'image/jpeg', size: 10 };
const cases = [
  ['single', 'studio/single-upload-form', 'SingleUploadForm', { beaches: [beach] }],
  ['bulk', 'studio/bulk-upload-queue', 'BulkUploadQueue', { beaches: [beach], drops: [] }],
  ['publication', 'studio/media-moderation-controls', 'MediaModerationControls', { mediaId: 'media', status: 'ready', moderationStatus: 'pending', visibility: 'private' }],
  ['report', 'media-report-form', 'MediaReportForm', { mediaId: 'media', returnTo: '/beaches/beach' }],
  ['triage', 'mod/report-triage-form', 'ReportTriageForm', { reportId: 'report', currentStatus: 'open' }],
];
function harness(entry, files = [file]) {
  const [kind, path, name, props] = entry;
  const slots = []; let cursor = 0, tree, refreshes = 0;
  const calls = [], navigator = { onLine: true }, window = new EventTarget();
  let respond = async () => ({ ok: true, mediaId: 'saved', message: 'Saved', publication: 'private' });
  const state = initial => { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; };
  const hooks = {
    useState: state, useRef: initial => { const i = cursor++; return slots[i] ??= { current: initial }; },
    useId: () => { const i = cursor++; return slots[i] ??= `_r_${i}_`; },
    useMemo: fn => fn(), useCallback: fn => fn, useTransition: () => [false, fn => fn()],
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    useActionState: action => [ { ok: false, message: null }, data => action(null, data), false ],
  };
  const action = async (...args) => { calls.push(args); return respond(...args); };
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename);
    const exports = {}; cache.set(filename, exports);
    const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
    } }).outputText;
    vm.runInNewContext(compiled, {
      exports, navigator, window, console, crypto, Intl,
      FormData: class { constructor(form) { this.values = form.values; } get(key) { return this.values[key] ?? null; } },
      require(imported) {
        if (imported === 'react') return hooks;
        if (imported === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
        if (imported === 'next/navigation') return { useRouter: () => ({ refresh() { refreshes++; }, push() {} }) };
        if (imported.startsWith('@/app/actions/')) return { submitMediaReportAction: action, triageModerationReportAction: action, requestMediaPublicationAction: action, keepMediaPrivateAction: action };
        if (imported === '@/lib/media/upload-client') return { uploadPrivateMediaFile: action };
        const base = imported.startsWith('@/') ? resolve(root, imported.slice(2)) : resolve(dirname(filename), imported);
        const target = [base, base + '.ts', base + '.tsx'].find(f => existsSync(f));
        assert.ok(target, imported); return load(target);
      },
    }, { filename });
    return exports;
  }
  const Component = load(resolve(root, 'components', path + '.tsx'))[name];
  function render() { cursor = 0; tree = Component(props); return tree; }
  function nodes(type) {
    const result = [];
    function walk(value) { if (!value || typeof value !== 'object') return; if (Array.isArray(value)) return value.forEach(walk); if (value.type === type) result.push(value); walk(value.props?.children); }
    walk(tree); return result;
  }
  const values = { beach_id: 'beach', capture_local_date: '2026-01-01', capture_taken_local: '09:00', reason: 'privacy', details: 'typed details', status: 'in_review', notes: 'typed notes', media_id: 'media', report_id: 'report' };
  const form = { values, elements: { namedItem: () => ({ files: [file] }) } };
  function submit() {
    if (kind === 'bulk' || kind === 'publication') return nodes('button')[0].props.onClick();
    const event = { currentTarget: form, preventDefault() {} };
    return nodes('form')[0].props.onSubmit(event);
  }
  render();
  if (kind === 'bulk') { nodes('input').find(n => n.props.type === 'file').props.onChange({ target: { files, value: '' } }); render(); }
  return { render, nodes, submit, calls, values, window, setOnline(value) { navigator.onLine = value; }, respond(fn) { respond = fn; }, get refreshes() { return refreshes; } };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

for (const entry of cases) {
  test(`${entry[0]}: offline zero calls; reconnect requires explicit submit`, async () => {
    const h = harness(entry); h.setOnline(false); h.submit(); await settle();
    assert.equal(h.calls.length, 0); h.render();
    assert.match(JSON.stringify(h.nodes('p')), /offline/i);
    h.setOnline(true); h.window.dispatchEvent(new Event('online')); await settle();
    assert.equal(h.calls.length, 0); h.render(); h.submit(); await settle(); assert.equal(h.calls.length, 1);
  });
  test(`${entry[0]}: same-tick duplicate blocked; rejection releases lock`, async () => {
    const h = harness(entry); let reject;
    h.respond(() => new Promise((_resolve, fail) => { reject = fail; }));
    h.submit(); h.submit(); assert.equal(h.calls.length, 1);
    h.render(); assert.equal(h.nodes('button')[0].props.disabled, true);
    reject(new Error('synthetic transport failure')); await settle(); h.render();
    assert.match(JSON.stringify(h.nodes('p')), /unconfirmed|unknown|failure/i);
    h.respond(async () => ({ ok: true, mediaId: 'saved', message: 'Saved' }));
    h.submit(); await settle(); assert.equal(h.calls.length, 2);
  });
}

for (const entry of cases.filter(c => ['report', 'triage'].includes(c[0]))) {
  test(`${entry[0]}: controlled drafts survive offline and failed actions`, async () => {
    const h = harness(entry);
    h.nodes('select')[0].props.onChange({ target: { value: entry[0] === 'report' ? 'privacy' : 'in_review' } });
    h.nodes('textarea')[0].props.onChange({ target: { value: 'unsaved draft' } }); h.render();
    h.setOnline(false); h.submit(); await settle(); h.render();
    assert.equal(h.nodes('textarea')[0].props.value, 'unsaved draft');
    assert.equal(h.nodes('select')[0].props.value, entry[0] === 'report' ? 'privacy' : 'in_review');
    h.setOnline(true); h.respond(async () => ({ ok: false, message: 'Denied' })); h.submit(); await settle(); h.render();
    assert.equal(h.nodes('textarea')[0].props.value, 'unsaved draft');
    assert.equal(h.nodes('p').find(p => p.props.role === 'alert').props.children, 'Denied');
  });
}

for (const entry of cases.filter(c => ['single', 'bulk'].includes(c[0]))) {
  test(`${entry[0]}: explicit saved-ID retry retains file and capture values`, async () => {
    const h = harness(entry); h.respond(async () => ({ ok: false, mediaId: 'saved', message: 'Publication unconfirmed', stage: 'publication' }));
    h.submit(); await settle(); h.render();
    h.respond(async () => ({ ok: true, mediaId: 'saved', publication: 'published' }));
    h.submit(); await settle();
    assert.equal(h.calls[0][0].submitForPublic, false);
    assert.equal(h.calls[1][0].savedMediaId, 'saved'); assert.equal(h.calls[1][0].file, file);
    assert.equal(h.calls[1][0].captureTakenLocal, h.calls[0][0].captureTakenLocal);
  });
}

test('publication: rejected and uncertain responses do not refresh or claim success', async () => {
  const h = harness(cases[2]); h.respond(async () => ({ ok: false, message: 'Denied' }));
  h.submit(); await settle(); h.render(); assert.equal(h.refreshes, 0);
  assert.equal(h.nodes('p').find(p => p.props.role === 'alert').props.children, 'Denied');
  h.respond(async () => { throw Error('network'); }); h.submit(); await settle(); h.render();
  assert.equal(h.refreshes, 0); assert.match(JSON.stringify(h.nodes('p')), /unconfirmed/i);
  const check = h.nodes('button').find(b => /Refresh/.test(b.props.children)); assert.ok(check); check.props.onClick(); assert.equal(h.refreshes, 1);
});

test('bulk: concurrency two; offline between jobs preserves completed files and does not replay', async () => {
  const h = harness(cases[1], [file, { ...file, name: 'second.jpg' }, { ...file, name: 'third.jpg' }]);
  const finish = [];
  h.respond(() => new Promise(resolve => finish.push(resolve)));
  h.submit(); h.submit(); assert.equal(h.calls.length, 2);
  h.setOnline(false);
  finish[0]({ ok: true, mediaId: 'first' }); finish[1]({ ok: true, mediaId: 'second' });
  await settle(); h.render(); assert.equal(h.calls.length, 2);
  assert.match(JSON.stringify(h.nodes('li')), /first/); assert.match(JSON.stringify(h.nodes('li')), /second/);
  assert.match(JSON.stringify(h.nodes('li')), /Not started/);
  h.setOnline(true); h.window.dispatchEvent(new Event('online')); await settle(); assert.equal(h.calls.length, 2);
  h.respond(async () => ({ ok: true, mediaId: 'third' })); h.submit(); await settle();
  assert.equal(h.calls.length, 3); assert.equal(h.calls[2][0].file.name, 'third.jpg');
});

test('single: validation error releases acquisition without an upload', async () => {
  const h = harness(cases[0]); const submit = h.nodes('form')[0].props.onSubmit;
  submit({ preventDefault() {}, currentTarget: { values: h.values, elements: { namedItem: () => ({ files: [{ ...file, size: 0 }] }) } } });
  await settle(); assert.equal(h.calls.length, 0);
  h.render(); h.submit(); await settle(); assert.equal(h.calls.length, 1);
});

test('publication: withdrawal waits for success and permission predicates remain', async () => {
  const entry = [...cases[2]]; entry[3] = { ...entry[3], ownerPublication: { published_at: '2026-01-01', withdrawn_at: null, blocked: false } };
  const h = harness(entry); assert.equal(h.nodes('button')[0].props.children, 'Unpublish');
  let finish; h.respond(() => new Promise(resolve => { finish = resolve; }));
  h.submit(); h.render(); assert.equal(h.refreshes, 0); assert.equal(h.nodes('button')[0].props.children, 'Unpublishing…');
  finish({ ok: true, message: 'Withdrawn' }); await settle(); assert.equal(h.refreshes, 1);
  for (const props of [{ ...entry[3], status: 'uploading' }, { ...entry[3], moderationStatus: 'removed' }, { ...entry[3], ownerPublication: { blocked: true } }]) {
    const denied = harness([...entry.slice(0, 3), props]); assert.equal(denied.nodes('button').length, 0); assert.equal(denied.calls.length, 0);
  }
});

test('interaction suite is registered exactly once in both offline commands', () => {
  const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts;
  for (const name of ['smoke', 'test:mvp-integration']) assert.equal(scripts[name].split(/\s+/).filter(arg => arg === 'scripts/interaction-reliability.test.mjs').length, 1);
});
