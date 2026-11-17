// HERO-48: manual capture entry on the SINGLE upload form, end to end offline.
// Executes production source in one node:vm context with a frozen clock:
//   SingleUploadForm (deterministic hooks) -> real lib/media/upload-client.ts
//   -> real prepareMediaUploadAction (app/actions/studio.ts) with real
//   beach-time / capture-time / upload-rules.
// Mocked: React rendering/hydration, Auth guard, Supabase DB (insert captured),
// Storage upload, finalize/publication actions. No browser, network, real
// Auth/Storage/RLS or database. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

const root = fileURLToPath(new URL('../src/', import.meta.url));
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };

const OWNER = '33333333-3333-4333-8333-333333333333';
const BEACH = { id: 'beach-synthetic', name: 'Synthetic Point', timezone: 'America/Los_Angeles' };
const UPLOAD_DAY = '2026-11-17'; // frozen "today" at the beach (upload happens on this day)
const CAPTURE_DAY = '2026-07-04'; // what the photographer types: a different day
const photo = { name: 'synthetic-wave.jpg', type: 'image/jpeg', size: 2048 };

function frozenDate(iso) {
  const fixed = new Date(iso).getTime();
  const Real = Date;
  class Frozen extends Real { constructor(...a) { super(...(a.length ? a : [fixed])); } static now() { return fixed; } }
  return Frozen;
}

function harness({ now = `${UPLOAD_DAY}T19:00:00.000Z`, props = {} } = {}) {
  const inserts = []; const sent = { storage: 0, finalize: 0, publish: 0 };
  const slots = []; let cursor = 0; let tree;
  const state = init => { const i = cursor++; if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init; return [slots[i], n => { slots[i] = typeof n === 'function' ? n(slots[i]) : n; }]; };
  const hooks = { useState: state, useRef: init => { const i = cursor++; return slots[i] ??= { current: init }; }, useMemo: fn => fn(), useCallback: fn => fn, useTransition: () => [false, fn => fn()], useSyncExternalStore: (_s, snap) => snap() };
  const context = vm.createContext({
    console, crypto, Intl, Promise, Number, setTimeout, clearTimeout, queueMicrotask,
    Date: frozenDate(now), navigator: { onLine: true }, window: new EventTarget(),
    FormData: class { constructor(f) { this.values = f.values; } get(k) { return this.values[k] ?? null; } },
  });
  const supabaseServer = {
    from(table) {
      const chain = {
        select() { return chain; }, eq() { return chain; },
        maybeSingle: async () => ({ data: table === 'beaches' ? BEACH : null }),
        insert: async (row) => { inserts.push({ table, row }); return { error: null }; },
      };
      return chain;
    },
  };
  let studio; // real server action module, wired with stubbed finalize/publication below
  const bindings = {
    react: hooks,
    'react/jsx-runtime': { jsx: (type, p) => ({ type, props: p }), jsxs: (type, p) => ({ type, props: p }) },
    'next/navigation': { useRouter: () => ({ refresh() {}, push() {} }) },
    'next/cache': { revalidatePath() {} },
    '@/lib/auth/guards': { requireRolesOrRedirect: async () => ({ userId: OWNER }) },
    '@/lib/media/drop-capture-lock': { isSurfDropCaptureLocked() { return false; } },
    '@/lib/supabase/server': { createClient: async () => supabaseServer },
    '@/lib/supabase/client': { createClient: () => ({ storage: { from: () => ({ upload: async () => { sent.storage++; return { error: null }; } }) } }) },
    '@/app/actions/owner-media-status': { getOwnerMediaStatusAction: () => { throw new Error('status action must not run'); } },
    get '@/app/actions/studio'() {
      return {
        prepareMediaUploadAction: studio.prepareMediaUploadAction,
        finalizeMediaUploadAction: async ({ mediaId } = {}) => { sent.finalize++; return { ok: true, mediaId }; },
        markMediaUploadFailedAction: async () => ({ ok: true }),
        requestMediaPublicationAction: async () => { sent.publish++; return { ok: true }; },
      };
    },
  };
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename);
    const exports = {}; cache.set(filename, exports);
    const src = readFileSync(filename, 'utf8').replace(/^["']use (server|client)["'];?/m, '');
    const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    const require = (name) => {
      if (name in bindings) return bindings[name];
      const b = name.startsWith('@/') ? resolve(root, name.slice(2)) : resolve(dirname(filename), name);
      const t = [b, b + '.ts', b + '.tsx'].find(f => existsSync(f) && !f.endsWith('/')); assert.ok(t, 'unresolved ' + name);
      return load(t);
    };
    vm.runInContext(`(function (exports, require) {${out}\n})`, context, { filename })(exports, require);
    return exports;
  }
  studio = load(resolve(root, 'app/actions/studio.ts'));
  const { SingleUploadForm } = load(resolve(root, 'components/studio/single-upload-form.tsx'));
  const render = () => { cursor = 0; tree = SingleUploadForm({ beaches: [BEACH], ...props }); return tree; };
  const all = () => { const r = []; (function walk(v) { if (!v || typeof v !== 'object') return; if (Array.isArray(v)) return v.forEach(walk); if (v.type) r.push(v); walk(v.props?.children); })(tree); return r; };
  const text = n => { let s = ''; (function walk(v) { if (v == null || v === false) return; if (typeof v !== 'object') { s += v; return; } if (Array.isArray(v)) return v.forEach(walk); walk(v.props?.children); })(n); return s; };
  const byName = name => all().find(n => n.props?.name === name);
  const byId = id => all().find(n => n.props?.id === id);
  const describedBy = n => (n.props['aria-describedby'] ?? '').split(/\s+/).filter(Boolean).map(byId).filter(Boolean).map(text).join(' ');
  const alert = () => text(all().find(n => n.props?.role === 'alert'));
  const status = () => text(all().find(n => n.props?.role === 'status'));
  async function submit(values, files = [photo]) {
    const form = { values: { beach_id: BEACH.id, capture_local_date: CAPTURE_DAY, capture_taken_local: '', submit_for_public: null, ...values }, elements: { namedItem: () => ({ files }) } };
    all().find(n => n.type === 'form').props.onSubmit({ currentTarget: form, preventDefault() {} });
    await settle(); render();
  }
  render();
  return { render, byName, describedBy, alert, status, submit, inserts, sent };
}

const media = h => h.inserts.filter(i => i.table === 'media_assets');
const assertNothingSent = h => { assert.equal(media(h).length, 0); assert.equal(h.sent.storage, 0); assert.equal(h.sent.finalize, 0); };
const assertValid = (h, ...names) => { for (const n of names) assert.notEqual(h.byName(n).props['aria-invalid'], true, `${n} must not be marked invalid`); };

test('photo with beach + capture date and blank exact time passes and stores NULL time, no default filled in', async () => {
  const h = harness();
  for (const blank of ['', '   ']) {
    await h.submit({ capture_taken_local: blank });
  }
  assert.equal(h.alert(), '');
  assert.match(h.status(), /Uploaded to private storage/);
  assert.equal(media(h).length, 2); assert.equal(h.sent.storage, 2); assert.equal(h.sent.publish, 0);
  for (const { row } of media(h)) {
    assert.equal(row.beach_id, BEACH.id);
    assert.equal(row.capture_local_date, CAPTURE_DAY);
    assert.equal(row.capture_taken_at, null, 'blank time must stay unknown, never midnight/now/upload time');
    assert.equal(row.visibility, 'private');
  }
  assertValid(h, 'beach_id', 'capture_local_date', 'capture_taken_local');
  // Time stays optional in markup; beach and date stay natively required.
  assert.equal(h.byName('capture_taken_local').props.required, undefined);
  assert.equal(h.byName('beach_id').props.required, true);
  assert.equal(h.byName('capture_local_date').props.required, true);
});

test('missing beach prevents submission and identifies the beach field', async () => {
  const h = harness();
  await h.submit({ beach_id: '' });
  assertNothingSent(h);
  const beach = h.byName('beach_id');
  assert.equal(beach.props['aria-invalid'], true);
  assert.match(h.describedBy(beach), /Select the beach/);
  assert.match(h.alert(), /Select the beach/);
  assertValid(h, 'capture_local_date', 'capture_taken_local');
});

test('missing capture date prevents submission and identifies the date field; fixing it clears the error', async () => {
  const h = harness();
  for (const date of ['', '  ']) {
    await h.submit({ capture_local_date: date });
    assertNothingSent(h);
    const field = h.byName('capture_local_date');
    assert.equal(field.props['aria-invalid'], true);
    assert.match(h.describedBy(field), /capture date/i);
    assert.match(h.alert(), /capture date/i);
    assertValid(h, 'beach_id', 'capture_taken_local');
  }
  // Positive control: the same form submits once the date is present.
  await h.submit({ capture_local_date: CAPTURE_DAY });
  assert.equal(media(h).length, 1);
  assertValid(h, 'beach_id', 'capture_local_date', 'capture_taken_local');
});

test('missing beach AND date: nothing is sent, beach is reported first; then date once beach is chosen', async () => {
  const h = harness();
  await h.submit({ beach_id: '', capture_local_date: '' });
  assertNothingSent(h);
  assert.equal(h.byName('beach_id').props['aria-invalid'], true);
  await h.submit({ capture_local_date: '' });
  assertNothingSent(h);
  assertValid(h, 'beach_id');
  assert.equal(h.byName('capture_local_date').props['aria-invalid'], true);
});

test('invalid exact time is tied to the time field and keeps its help text', async () => {
  const h = harness();
  await h.submit({ capture_taken_local: '25:00' });
  assertNothingSent(h);
  const time = h.byName('capture_taken_local');
  assert.equal(time.props['aria-invalid'], true);
  assert.match(h.describedBy(time), /never filled in for you/);
  assert.match(h.describedBy(time), /Capture time must be/);
  assertValid(h, 'beach_id', 'capture_local_date');
});

test('submitted capture date survives an upload made on a different day (clock frozen)', async () => {
  const h = harness();
  // Control: the frozen clock is in effect, so the date field defaults to the upload day.
  assert.equal(h.byName('capture_local_date').props.defaultValue, UPLOAD_DAY);
  await h.submit({ capture_local_date: CAPTURE_DAY, capture_taken_local: '' });
  await h.submit({ capture_local_date: CAPTURE_DAY, capture_taken_local: '07:30' });
  const [blank, timed] = media(h).map(m => m.row);
  assert.equal(blank.capture_local_date, CAPTURE_DAY); assert.notEqual(blank.capture_local_date, UPLOAD_DAY);
  assert.equal(blank.capture_taken_at, null);
  assert.equal(timed.capture_local_date, CAPTURE_DAY);
  assert.equal(timed.capture_taken_at, '2026-07-04T14:30:00.000Z'); // 07:30 PDT at the beach
});

test('late-evening upload across the UTC date line keeps the typed beach-local date', async () => {
  // 2026-11-18T05:30Z is still 2026-11-17 at an America/Los_Angeles beach.
  const h = harness({ now: '2026-11-18T05:30:00.000Z' });
  assert.equal(h.byName('capture_local_date').props.defaultValue, UPLOAD_DAY);
  await h.submit({ capture_local_date: '2026-11-16' });
  assert.equal(media(h)[0].row.capture_local_date, '2026-11-16');
  assert.equal(media(h)[0].row.capture_taken_at, null);
});

test('a prefilled capture date replaces the today default', async () => {
  const h = harness({ props: { defaultCaptureDate: CAPTURE_DAY } });
  assert.equal(h.byName('capture_local_date').props.defaultValue, CAPTURE_DAY);
});
