import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// TES-3: when Storage cannot say where a hidden item's file is (both checks
// answer 503), the moderator must hear "could not confirm", not "not secured",
// and keep the retry. Real modules are transpiled; only framework, auth and
// Supabase boundaries are stubbed. Ids and paths are synthetic.
const require = createRequire(import.meta.url);
const ts = require('typescript');
function loader(boundaries) {
  const cache = new Map();
  const load = name => {
    if (name in boundaries) return boundaries[name];
    if (cache.has(name)) return cache.get(name);
    assert.ok(name.startsWith('@/'), `Unexpected module: ${name}`);
    const base = fileURLToPath(new URL(`../src/${name.slice(2)}`, import.meta.url));
    const file = base + (existsSync(`${base}.ts`) ? '.ts' : '.tsx');
    const code = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    const mod = { exports: {} };
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require: load, Promise, Error }, { filename: file });
    cache.set(name, mod.exports);
    return mod.exports;
  };
  return load;
}

const MEDIA = '00000000-0000-4000-8000-0000000000d4';
const OWNER_PATH = 'owner-synthetic/clip.mp4';
const HIDDEN_PATH = `hidden/${MEDIA}/clip.mp4`;
const unavailable = () => { throw Object.assign(new Error('synthetic 503'), { status: 503 }); };

// answers: path -> list of exists() answers in call order (true/false or 'down').
function storage({ answers, move = async () => ({ data: null, error: new Error('synthetic move failure') }) }) {
  const moves = [];
  const bucket = {
    async exists(path) {
      const next = answers[path].shift();
      if (next === 'down') unavailable();
      return next ? { data: true, error: null } : { data: false, error: { status: 404 } };
    },
    async move(from, to) { moves.push([from, to]); return move(from, to); },
  };
  const row = { id: MEDIA, storage_bucket: 'media-private', storage_path: OWNER_PATH, moderation_status: 'removed' };
  const admin = {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }),
    storage: { from: () => bucket },
  };
  const lib = loader({ 'server-only': {}, '@/lib/supabase/admin': { createAdminClient: () => admin } })('@/lib/media/hidden-media-storage');
  return { lib, moves };
}

test('both file checks down: secure is unconfirmed, nothing moves, and page state is unknown', async () => {
  let s = storage({ answers: { [OWNER_PATH]: ['down'], [HIDDEN_PATH]: ['down'] } });
  assert.deepEqual({ ...(await s.lib.secureHiddenMediaStorage(MEDIA)) }, { ok: false, reason: 'unconfirmed' });
  assert.deepEqual(s.moves, []);
  s = storage({ answers: { [OWNER_PATH]: ['down'], [HIDDEN_PATH]: ['down'] } });
  assert.equal(await s.lib.hiddenMediaStorageState(MEDIA), 'unknown');
});

test('a failed move is "not secured" only when the original is seen at the owner path afterwards', async () => {
  let s = storage({ answers: { [OWNER_PATH]: [true, true], [HIDDEN_PATH]: [false, false] } });
  assert.deepEqual({ ...(await s.lib.secureHiddenMediaStorage(MEDIA)) }, { ok: false, reason: 'storage_error' });
  assert.deepEqual(s.moves, [[OWNER_PATH, HIDDEN_PATH]]);
  s = storage({ answers: { [OWNER_PATH]: [true, 'down'], [HIDDEN_PATH]: [false, 'down'] } });
  assert.deepEqual({ ...(await s.lib.secureHiddenMediaStorage(MEDIA)) }, { ok: false, reason: 'unconfirmed' });
  s = storage({ answers: { [OWNER_PATH]: [true, false], [HIDDEN_PATH]: [false, true] } });
  assert.deepEqual({ ...(await s.lib.secureHiddenMediaStorage(MEDIA)) }, { ok: true, moved: true }, 'lost reply still secured');
});

function actions(secureResult) {
  const calls = [];
  const load = loader({
    'next/cache': { revalidatePath: p => calls.push(['refresh', p]) },
    '@/lib/auth/guards': { requireRolesOrRedirect: async () => {} },
    '@/lib/media/hidden-media-storage': { secureHiddenMediaStorage: async id => { calls.push(['secure', id]); return secureResult; } },
    '@/lib/supabase/server': { createClient: async () => ({ rpc: async () => ({ data: { outcome: 'hidden' }, error: null }) }) },
  });
  return { ...load('@/app/actions/moderation-reports'), calls };
}
const fd = fields => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.set(k, v); return f; };

test('hide and retry actions say "could not confirm" for unconfirmed, and "not secured" only when confirmed', async () => {
  let a = actions({ ok: false, reason: 'unconfirmed' });
  let r = await a.hideReportedMediaAction({}, fd({ media_id: MEDIA, notes: 'synthetic violation' }));
  assert.equal(r.ok, false);
  assert.equal(r.storage, 'unknown');
  assert.match(r.message, /could not confirm whether the stored file is secured/);
  assert.match(r.message, /may still work/);
  assert.match(r.message, /Finish securing file/);
  assert.doesNotMatch(r.message, /not secured yet|original is kept/);

  r = await a.secureHiddenMediaAction({}, fd({ media_id: MEDIA }));
  assert.equal(r.ok, false);
  assert.equal(r.storage, 'unknown');
  assert.match(r.message, /Could not confirm whether the stored file is secured/);
  assert.match(r.message, /may still work/);
  assert.doesNotMatch(r.message, /not secured yet|Nothing was lost/);

  a = actions({ ok: false, reason: 'storage_error' });
  r = await a.hideReportedMediaAction({}, fd({ media_id: MEDIA, notes: 'synthetic violation' }));
  assert.equal(r.storage, 'pending');
  assert.match(r.message, /not secured yet/);
  r = await a.secureHiddenMediaAction({}, fd({ media_id: MEDIA }));
  assert.equal(r.storage, 'pending');
  assert.match(r.message, /Nothing was lost/);
});

function renderForm(storageState, formState = { ok: false, message: null }, pending = false) {
  const { SecureHiddenMediaForm } = loader({
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@/components/use-reliable-submit': { useReliableForm: () => ({ state: formState, pending, onSubmit: () => {} }) },
    '@/components/ui-links': { primaryButtonClass: 'btn' },
    '@/app/actions/moderation-reports': { secureHiddenMediaAction: async () => formState },
  })('@/components/mod/secure-hidden-media-form');
  return renderToStaticMarkup(React.createElement(SecureHiddenMediaForm, { mediaId: MEDIA, storageState }));
}
const retryButton = /<button type="submit" class="btn">Finish securing file<\/button>/;

test('form: unknown state says it could not be confirmed, warns about earlier links and keeps retry', () => {
  const html = renderForm('unknown');
  assert.match(html, /data-storage-state="unknown"/);
  // Exact wording from the TES-3 brief.
  assert.match(html, /<p class="text-sm text-zinc-900" data-storage-state="unknown">We couldn’t confirm the file’s status\. Previously shared links may still work\. Use ‘Finish securing file’ to check again\.<\/p>/);
  assert.doesNotMatch(html, /not secured yet/);
  // No promise about the file that an unconfirmed state cannot back up.
  assert.doesNotMatch(html, /never deletes|keeps the original|Nothing was lost/);
  assert.match(html, retryButton);
  assert.match(html, new RegExp(`name="media_id" value="${MEDIA}"`));

  const pending = renderForm('pending');
  assert.match(pending, /data-storage-state="pending"/);
  assert.match(pending, /The stored file is not secured yet/);
  assert.match(pending, retryButton);
});

test('form: a failed retry updates the notice to what it learned, and keeps retry', () => {
  const unconfirmed = renderForm('pending', { ok: false, message: 'synthetic', storage: 'unknown' });
  assert.match(unconfirmed, /data-storage-state="unknown"/);
  assert.doesNotMatch(unconfirmed, /not secured yet/);
  assert.match(unconfirmed, retryButton);
  const confirmed = renderForm('unknown', { ok: false, message: 'synthetic', storage: 'pending' });
  assert.match(confirmed, /data-storage-state="pending"/);
  // Network failure with no storage answer keeps the page's own check.
  assert.match(renderForm('unknown', { ok: false, message: 'synthetic offline' }), /data-storage-state="unknown"/);
});
