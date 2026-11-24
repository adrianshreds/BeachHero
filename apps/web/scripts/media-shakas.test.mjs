// HERO-81 offline tests: shaka parsing, server action wiring and viewer
// rendering with mocked Supabase boundaries. Not RLS, Auth or browser proof;
// the database contract is supabase/tests/media_shakas.sql and concurrent API
// requests are scripts/media-shakas.integration.mts.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const require = createRequire(import.meta.url);
const ts = require('typescript');

const MEDIA_ID = '11111111-2222-4333-8444-555555555555';
const item = { id: MEDIA_ID, beachSlug: 'rincon', beachName: 'Rincón', mediaType: 'photo', photographerDisplayName: 'Synthetic Shooter', captureLocalDate: '2024-02-29', publicUrl: `/api/media/${MEDIA_ID}/content` };

function setup({ user = null, rpc = async () => ({ data: null, error: null }), calls = [], shakaComponent, shakas = true } = {}) {
  const cache = {};
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    rpc: async (name, args) => { calls.push([name, args]); return rpc(name, args); },
  };
  const boundary = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'next/link': { __esModule: true, default: ({ children, ...props }) => React.createElement('a', props, children) },
    'next/navigation': { notFound: () => { throw Error('NOT_FOUND'); } },
    '@/lib/media/gallery': { getPublicGalleryItem: async () => ({ ok: true, item }), isValidCaptureLocalDate: () => true },
    '@/lib/supabase/server': { createClient: async () => client },
    '@/components/media-report-form': { MediaReportForm: () => null },
    '@/components/public-media-preview': { PublicMediaPreview: () => null },
  };
  // TES simple MVP hides shakas by default; HERO-81 tests run with the flag on.
  if (shakas !== 'real') boundary['@/lib/simple-mvp'] = { SIMPLE_MVP_FEATURES: { shakas } };
  if (shakaComponent) boundary['@/components/media-shaka'] = shakaComponent;
  function load(name) {
    if (name in boundary) return boundary[name];
    if (name in cache) return cache[name];
    const path = name.replace(/^@\//, 'src/');
    const file = resolve(path + (/\.tsx?$/.test(path) ? '' : existsSync(path + '.ts') ? '.ts' : '.tsx'));
    const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const mod = { exports: {} };
    cache[name] = mod.exports;
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require: load, Date, Intl, URL, URLSearchParams, FormData }, { filename: file });
    return cache[name] = mod.exports;
  }
  return { load, calls };
}

const summaryRow = (count, has = false, owner = false) => [{ shaka_count: count, viewer_has_shaka: has, viewer_is_owner: owner }];

test('summary parsing accepts one row and rejects missing or malformed rows', () => {
  const s = setup().load('@/lib/media/shaka-summary');
  assert.deepEqual({ ...s.parseShakaSummary(summaryRow(3, true)) }, { count: 3, viewerHasShaka: true, viewerIsOwner: false });
  assert.equal(s.parseShakaSummary([{ shaka_count: '2', viewer_has_shaka: false, viewer_is_owner: true }]).count, 2, 'bigint may arrive as a string');
  assert.equal(s.parseShakaSummary([]), null, 'zero rows: not public');
  assert.equal(s.parseShakaSummary(null), null);
  assert.equal(s.parseShakaSummary([{ shaka_count: -1 }]), null);
  assert.equal(s.parseShakaSummary([{ shaka_count: 'x' }]), null);
  assert.equal(s.shakaCountLabel(1), '1 shaka');
  assert.equal(s.shakaCountLabel(0), '0 shakas');
  assert.equal(s.parseShakaIntent('give'), 'give');
  assert.equal(s.parseShakaIntent('withdraw'), 'withdraw');
  assert.equal(s.parseShakaIntent('toggle'), null);
});

test('database errors map to fixed messages and never echo database text', () => {
  const s = setup().load('@/lib/media/shaka-summary');
  assert.equal(s.shakaErrorMessage('authentication required'), s.SHAKA_SIGN_IN_MESSAGE);
  assert.equal(s.shakaErrorMessage('you cannot give a shaka to your own media'), s.SHAKA_OWN_MEDIA_MESSAGE);
  assert.equal(s.shakaErrorMessage('media is not available for shakas'), s.SHAKA_UNAVAILABLE_MESSAGE);
  assert.equal(s.shakaErrorMessage('relation "public.media_shakas" secret detail'), s.SHAKA_FAILED_MESSAGE);
  assert.equal(s.shakaErrorMessage(undefined), s.SHAKA_FAILED_MESSAGE);
});

function form(fields) {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
}
const initial = { ok: false, message: null, summary: null };

test('action: signed-out callers get the sign-in message and no RPC runs', async () => {
  const calls = [];
  const s = setup({ calls });
  const { setMediaShakaAction } = s.load('@/app/actions/media-shaka');
  const out = await setMediaShakaAction(initial, form({ media_id: MEDIA_ID, intent: 'give' }));
  assert.equal(out.ok, false);
  assert.equal(out.message, 'Sign in to give a shaka.');
  assert.deepEqual(calls, []);
});

test('action: malformed media id or intent never reaches the database', async () => {
  const calls = [];
  const s = setup({ user: { id: 'u' }, calls });
  const { setMediaShakaAction } = s.load('@/app/actions/media-shaka');
  for (const fields of [{ media_id: 'not-a-uuid', intent: 'give' }, { media_id: MEDIA_ID, intent: 'toggle' }, { media_id: MEDIA_ID }]) {
    const out = await setMediaShakaAction(initial, form(fields));
    assert.equal(out.ok, false);
  }
  assert.deepEqual(calls, []);
});

test('action: give and withdraw call their own idempotent RPC and return the confirmed summary', async () => {
  const calls = [];
  const s = setup({ user: { id: 'u' }, calls, rpc: async name => ({ data: summaryRow(name === 'give_media_shaka' ? 4 : 3, name === 'give_media_shaka'), error: null }) });
  const { setMediaShakaAction } = s.load('@/app/actions/media-shaka');
  const given = await setMediaShakaAction(initial, form({ media_id: MEDIA_ID, intent: 'give' }));
  assert.equal(given.ok, true);
  assert.equal(given.message, 'Shaka given.');
  assert.deepEqual({ ...given.summary }, { count: 4, viewerHasShaka: true, viewerIsOwner: false });
  const withdrawn = await setMediaShakaAction(initial, form({ media_id: MEDIA_ID, intent: 'withdraw' }));
  assert.equal(withdrawn.ok, true);
  assert.equal(withdrawn.summary.viewerHasShaka, false);
  assert.deepEqual(calls.map(([n, a]) => [n, a.p_media_id]), [['give_media_shaka', MEDIA_ID], ['withdraw_media_shaka', MEDIA_ID]]);
});

test('action: unpublished media closes shakas; a withdrawal there still succeeds', async () => {
  const s = setup({ user: { id: 'u' }, rpc: async name => name === 'give_media_shaka'
    ? { data: null, error: { message: 'media is not available for shakas' } }
    : { data: [], error: null } });
  const { setMediaShakaAction } = s.load('@/app/actions/media-shaka');
  const give = await setMediaShakaAction(initial, form({ media_id: MEDIA_ID, intent: 'give' }));
  assert.equal(give.ok, false);
  assert.equal(give.message, 'This media is no longer public, so shakas are closed.');
  const withdraw = await setMediaShakaAction(initial, form({ media_id: MEDIA_ID, intent: 'withdraw' }));
  assert.equal(withdraw.ok, true);
  assert.equal(withdraw.summary, null);
});

async function renderViewer({ user = null, rpc, shakas = true, calls } = {}) {
  const s = setup({ user, rpc, shakas, calls });
  const Page = s.load('@/app/beaches/[slug]/media/[id]/page').default;
  const tree = await Page({ params: Promise.resolve({ slug: 'rincon', id: MEDIA_ID }), searchParams: Promise.resolve({}) });
  return renderToStaticMarkup(tree);
}

test('TES simple MVP: shakas are off by default and the viewer neither looks them up nor renders them', async () => {
  const flags = setup({ shakas: 'real' }).load('@/lib/simple-mvp');
  assert.equal(flags.SIMPLE_MVP_FEATURES.shakas, false);
  for (const user of [null, { id: 'u' }]) {
    const calls = [];
    const html = await renderViewer({ user, shakas: false, calls, rpc: async () => ({ data: summaryRow(2), error: null }) });
    assert.doesNotMatch(html, /shaka/i);
    assert.match(html, /Photo credit:/);
    assert.equal(calls.length, 0, 'no shaka summary RPC');
  }
});

test('viewer: anonymous visitors see the count and a sign-in link that returns to the viewer', async () => {
  const html = await renderViewer({ rpc: async () => ({ data: summaryRow(2), error: null }) });
  assert.match(html, /2 shakas/);
  assert.match(html, /Sign in to give a shaka/);
  const signIn = /<a href="([^"]+)"[^>]*>Sign in to give a shaka<\/a>/.exec(html)?.[1];
  assert.ok(signIn?.startsWith('/sign-in?next=%2Fbeaches%2Frincon%2Fmedia%2F11111111-2222-4333-8444-555555555555'), signIn);
  assert.doesNotMatch(signIn, /report/, 'shaka sign-in returns to the viewer, not the report form');
  assert.doesNotMatch(html, /Give a shaka<\/button>/);
});

test('viewer: a shaka lookup failure or missing support hides the panel but keeps the media', async () => {
  for (const rpc of [async () => ({ data: null, error: { message: 'function does not exist' } }), async () => { throw Error('down'); }, async () => ({ data: [], error: null })]) {
    const html = await renderViewer({ rpc });
    assert.doesNotMatch(html, /shaka/i);
    assert.match(html, /Photo credit:/);
  }
});

test('viewer: signed-in member gets give or withdraw; the owner gets no button', async () => {
  let html = await renderViewer({ user: { id: 'u' }, rpc: async () => ({ data: summaryRow(0), error: null }) });
  assert.match(html, /0 shakas/);
  assert.match(html, /name="intent" value="give"/);
  assert.match(html, />Give a shaka<\/button>/);
  html = await renderViewer({ user: { id: 'u' }, rpc: async () => ({ data: summaryRow(1, true), error: null }) });
  assert.match(html, /name="intent" value="withdraw"/);
  assert.match(html, />Withdraw shaka<\/button>/);
  html = await renderViewer({ user: { id: 'owner' }, rpc: async () => ({ data: summaryRow(5, false, true), error: null }) });
  assert.match(html, /5 shakas/);
  assert.doesNotMatch(html, /<button[^>]*>[^<]*shaka/i);
  assert.match(html, /Other members can give your media a shaka/);
});

test('viewer: a Supabase anonymous session gets the sign-in link, not the give button (QA #69)', async () => {
  const html = await renderViewer({ user: { id: 'anon-session', is_anonymous: true }, rpc: async () => ({ data: summaryRow(2), error: null }) });
  assert.match(html, /2 shakas/);
  assert.match(html, />Sign in to give a shaka<\/a>/);
  assert.doesNotMatch(html, /Give a shaka<\/button>/);
  assert.doesNotMatch(html, /name="intent"/);
});

test('action: a Supabase anonymous session is refused before any shaka RPC', async () => {
  const calls = [];
  const s = setup({ user: { id: 'anon-session', is_anonymous: true }, calls, rpc: async () => ({ data: summaryRow(1, true), error: null }) });
  const { setMediaShakaAction } = s.load('@/app/actions/media-shaka');
  const fd = new FormData(); fd.set('media_id', MEDIA_ID); fd.set('intent', 'give');
  const result = await setMediaShakaAction({ ok: false, message: null, summary: null }, fd);
  assert.equal(result.ok, false);
  assert.equal(result.message, 'Sign in to give a shaka.');
  assert.equal(calls.filter(([name]) => /shaka/.test(name) && name !== 'media_shaka_summary').length, 0);
});

test('panel view: closing after publication withdrawal hides the count and every control (QA #69)', () => {
  const s = setup().load('@/lib/media/shaka-summary');
  const summary = { count: 4, viewerHasShaka: true, viewerIsOwner: false };
  assert.deepEqual({ ...s.shakaPanelView({ closed: true, summary, member: true }) }, { showCount: false, control: 'none' });
  assert.deepEqual({ ...s.shakaPanelView({ closed: true, summary: { ...summary, viewerIsOwner: true }, member: true }) }, { showCount: false, control: 'none' });
  assert.deepEqual({ ...s.shakaPanelView({ closed: false, summary, member: true }) }, { showCount: true, control: 'toggle' });
  assert.deepEqual({ ...s.shakaPanelView({ closed: false, summary, member: false }) }, { showCount: true, control: 'sign-in' });
  assert.deepEqual({ ...s.shakaPanelView({ closed: false, summary: { ...summary, viewerIsOwner: true }, member: true }) }, { showCount: true, control: 'owner-note' });
  assert.equal(s.isShakaMember(null), false);
  assert.equal(s.isShakaMember({ id: 'a', is_anonymous: true }), false);
  assert.equal(s.isShakaMember({ id: 'm', is_anonymous: false }), true);
  assert.equal(s.isShakaMember({ id: 'm' }), true);
  // The component renders the count only through the view, and the status/alert regions stay outside it.
  const src = readFileSync('src/components/media-shaka.tsx', 'utf8');
  assert.match(src, /view\.showCount \? \(\s*<p id=\{ids\.count\}/);
  assert.equal((src.match(/shakaCountLabel\(/g) ?? []).length, 1);
  assert.match(src, /role="status"/);
});

test('shaka panel keeps live regions mounted and labels the button by the count', async () => {
  const html = await renderViewer({ user: { id: 'u' }, rpc: async () => ({ data: summaryRow(1), error: null }) });
  assert.match(html, /role="status"/);
  assert.match(html, /role="alert"/);
  const countId = /<p id="([^"]+-count)"/.exec(html)?.[1];
  assert.ok(countId);
  assert.ok(html.includes(`aria-describedby="${countId}"`));
});

test('shaka code stays separate from identity claims, points and rankings', () => {
  for (const file of ['src/lib/media/shaka-summary.ts', 'src/lib/media/shakas.ts', 'src/app/actions/media-shaka.ts', 'src/components/media-shaka.tsx']) {
    const text = readFileSync(file, 'utf8').replace(/^\s*(\/\/|\*|\/\*\*).*$/gm, '');
    assert.doesNotMatch(text, /ledger|ranking|standings|identity_claim|points/i, file);
  }
  const sql = readFileSync('../../supabase/migrations/20261118210000_hero81_media_shakas.sql', 'utf8').replace(/--.*$/gm, '');
  assert.doesNotMatch(sql, /ledger|ranking|standings|identity_claim|points/i);
});
