import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StorageClient } from '@supabase/storage-js';
const require = createRequire(import.meta.url);
const ts = require('typescript');

// TES-3: when the file checks themselves fail (both answer 503 from the real
// supabase-js Storage client), the moderator sees that the file's status could
// not be confirmed, never a definite "not secured" claim, and Retry stays. A successful retry clears the
// warning and the button in the same client render, without a page refresh.
// The real Storage client runs against a synthetic fetch; the real form and
// submit hook run with minimal React hook shims. Ids and paths are synthetic.

const UNKNOWN = 'We couldn’t confirm the file’s status. Previously shared links may still work. Use ‘Finish securing file’ to check again.';
const MEDIA = '00000000-0000-4000-8000-00000000e503';
const OWNER_PATH = `00000000-0000-4000-8000-0000000000aa/${MEDIA}/original.jpg`;
const HIDDEN_PATH = `hidden/${MEDIA}/original.jpg`;

function makeLoader(boundary, globals = {}) {
  const cache = {};
  function fileFor(name, fromDir) {
    const base = name.startsWith('@/') ? resolve(name.replace(/^@\//, 'src/')) : resolve(fromDir, name);
    if (/\.tsx?$/.test(base)) return base;
    return existsSync(base + '.ts') ? base + '.ts' : base + '.tsx';
  }
  function load(name, fromDir = resolve('src')) {
    if (name in boundary) return boundary[name];
    const file = fileFor(name, fromDir);
    if (file in cache) return cache[file];
    const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const mod = { exports: {} };
    cache[file] = mod.exports;
    vm.runInNewContext(code, { ...globals, module: mod, exports: mod.exports, require: n => load(n, dirname(file)) }, { filename: file });
    return cache[file] = mod.exports;
  }
  return load;
}

// --- storage: real supabase-js Storage client, synthetic HTTP answers ---------

function storageHarness({ original, hidden, move = 200, afterMove }) {
  const calls = [];
  let moved = false;
  const statusFor = path => {
    const table = moved && afterMove ? afterMove : { original, hidden };
    return path.endsWith(OWNER_PATH) ? table.original : table.hidden;
  };
  const fetch = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    calls.push([method, String(url)]);
    if (String(url).endsWith('/object/move')) {
      moved = true;
      return new Response(JSON.stringify(move === 200 ? { message: 'Successfully moved' } : { error: 'synthetic', message: 'synthetic failure' }), { status: move, headers: { 'content-type': 'application/json' } });
    }
    const status = statusFor(decodeURIComponent(String(url)));
    return new Response(null, { status });
  };
  const storage = new StorageClient('http://storage.invalid/storage/v1', {}, fetch);
  const row = { id: MEDIA, storage_bucket: 'media-private', storage_path: OWNER_PATH, moderation_status: 'removed' };
  const admin = {
    storage,
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }),
  };
  const load = makeLoader({ 'server-only': {}, '@/lib/supabase/admin': { createAdminClient: () => admin } });
  return { mod: load('@/lib/media/hidden-media-storage'), calls };
}

const moves = calls => calls.filter(([, url]) => url.endsWith('/object/move')).length;

test('both file checks answer 503: state is unknown, the retry reports unconfirmed and moves nothing', async () => {
  const h = storageHarness({ original: 503, hidden: 503 });
  assert.equal(await h.mod.hiddenMediaStorageState(MEDIA), 'unknown');
  assert.deepEqual({ ...(await h.mod.secureHiddenMediaStorage(MEDIA)) }, { ok: false, reason: 'unconfirmed' });
  assert.equal(moves(h.calls), 0, 'never moves on an unconfirmed location');
  const heads = h.calls.filter(([m]) => m === 'HEAD').map(([, u]) => decodeURIComponent(u));
  assert.ok(heads.some(u => u.endsWith(OWNER_PATH)) && heads.some(u => u.endsWith(HIDDEN_PATH)), 'both locations were checked');
});

test('definite answers keep their meaning; only an unconfirmed original becomes unconfirmed', async () => {
  const cases = [
    [{ original: 200, hidden: 404 }, 'pending', { ok: true, moved: true }, 1],
    [{ original: 404, hidden: 200 }, 'secured', { ok: true, moved: false }, 0],
    // Original confirmed present: old links do work, so this stays a definite "not secured".
    [{ original: 200, hidden: 503 }, 'pending', { ok: false, reason: 'storage_error' }, 0],
    [{ original: 503, hidden: 404 }, 'unknown', { ok: false, reason: 'unconfirmed' }, 0],
    [{ original: 404, hidden: 503 }, 'unknown', { ok: false, reason: 'unconfirmed' }, 0],
    // Move reply fails and the follow-up checks also answer 503.
    [{ original: 200, hidden: 404, move: 500, afterMove: { original: 503, hidden: 503 } }, 'pending', { ok: false, reason: 'unconfirmed' }, 1],
    // Move reply fails but the original is confirmed still there.
    [{ original: 200, hidden: 404, move: 500, afterMove: { original: 200, hidden: 404 } }, 'pending', { ok: false, reason: 'storage_error' }, 1],
  ];
  for (const [answers, state, result, moveCount] of cases) {
    const label = JSON.stringify(answers);
    assert.equal(await storageHarness(answers).mod.hiddenMediaStorageState(MEDIA), state, label);
    const h = storageHarness(answers);
    assert.deepEqual({ ...(await h.mod.secureHiddenMediaStorage(MEDIA)) }, result, label);
    assert.equal(moves(h.calls), moveCount, label);
  }
});

// --- client form: real component and real submit hook ------------------------

function formHarness(actionResults) {
  const slots = [];
  let cursor = 0;
  const hooks = {
    useState: initial => {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    },
    useRef: initial => {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
  };
  const submitted = [];
  const results = [...actionResults];
  const load = makeLoader({
    react: { ...React, ...hooks },
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@/components/offline-notice': { getCurrentConnectivityHint: () => 'online' },
    '@/components/ui-links': { primaryButtonClass: 'btn' },
    '@/app/actions/moderation-reports': {
      secureHiddenMediaAction: async (_prev, data) => { submitted.push(data.get('media_id')); return results.shift(); },
    },
  }, {
    // The hook reads the submitted form with `new FormData(form)`; the synthetic
    // form element carries its fields as a plain map.
    FormData: class { constructor(form) { this.fields = new Map(Object.entries(form?.fields ?? {})); } get(k) { return this.fields.get(k) ?? null; } },
  });
  const { SecureHiddenMediaForm } = load('@/components/mod/secure-hidden-media-form');
  let tree;
  const render = props => { cursor = 0; tree = SecureHiddenMediaForm(props); return renderToStaticMarkup(tree); };
  const findForm = node => {
    if (!node || typeof node !== 'object') return null;
    if (node.type === 'form') return node;
    for (const child of React.Children.toArray(node.props?.children)) { const hit = findForm(child); if (hit) return hit; }
    return null;
  };
  const submit = async () => {
    const form = findForm(tree);
    assert.ok(form, 'form is rendered');
    await form.props.onSubmit({ preventDefault() {}, currentTarget: { fields: { media_id: MEDIA } } });
  };
  return { render, submit, submitted };
}

test('unknown status: exact warning, Retry stays, no definite unsecured claim', () => {
  const h = formHarness([]);
  for (const props of [{ mediaId: MEDIA, storageState: 'unknown' }]) {
    const html = h.render(props);
    assert.ok(html.includes(UNKNOWN), 'shows the unconfirmed-status message');
    assert.doesNotMatch(html, /not secured yet|never deletes|Retrying is safe/);
    assert.match(html, /<button type="submit"[^>]*>Finish securing file<\/button>/);
    assert.match(html, new RegExp(`name="media_id" value="${MEDIA}"`));
  }
  const pending = h.render({ mediaId: MEDIA, storageState: 'pending' });
  assert.match(pending, /The stored file is not secured yet, so a link shared before the hide may still work\./);
  assert.ok(!pending.includes(UNKNOWN));
});

test('a retry that still cannot confirm keeps the warning and Retry; a successful retry clears both without refresh', async () => {
  const h = formHarness([
    { ok: false, message: 'synthetic: still could not confirm. Try again.', storage: 'unknown' },
    { ok: true, message: 'The stored file is secured. Links shared before the hide no longer work.' },
  ]);
  const props = { mediaId: MEDIA, storageState: 'unknown' };
  h.render(props);
  await h.submit();
  let html = h.render(props);
  assert.match(html, /<p role="alert"[^>]*>synthetic: still could not confirm\. Try again\.<\/p>/);
  assert.ok(html.includes(UNKNOWN), 'uncertainty warning kept');
  assert.match(html, />Finish securing file<\/button>/, 'Retry still available');

  // Same props (no server refresh yet): the client render alone drops the warning and button.
  await h.submit();
  html = h.render(props);
  assert.deepEqual(h.submitted, [MEDIA, MEDIA]);
  assert.doesNotMatch(html, /<button|Finish securing file|data-storage-state/);
  assert.match(html, /<p role="alert"[^>]*><\/p>/, 'no error left behind');
  assert.ok(!html.includes(UNKNOWN), 'warning cleared');
  assert.match(html, /<p role="status" aria-live="polite"[^>]*>The stored file is secured\. Links shared before the hide no longer work\.<\/p>/);
});

test('wiring: the report page passes the unconfirmed state to the form', () => {
  const page = readFileSync('src/app/mod/reports/[id]/page.tsx', 'utf8');
  assert.match(page, /<SecureHiddenMediaForm mediaId=\{media\.id\} storageState=\{hiddenStorage==="pending"\?"pending":"unknown"\}\/>/);
  const actions = readFileSync('src/app/actions/moderation-reports.ts', 'utf8');
  assert.doesNotMatch(actions, /^export const/m, 'a "use server" module exports only async functions');
});
