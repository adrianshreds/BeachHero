import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const require = createRequire(import.meta.url);
const ts = require('typescript');

// Source modules are transpiled and executed; only framework boundaries and React hooks
// are injected so handlers can be invoked directly. This is module-level evidence, not
// a real DOM/browser keyboard or focus test.
function setup({ unavailable = false } = {}) {
  let state;
  const ref = { current: null };
  const cache = {};
  const boundary = {
    react: {
      ...React,
      useState: initial => { state ??= initial; return [state, next => { state = typeof next === 'function' ? next(state) : next; }]; },
      useRef: () => ref,
      useId: () => 'menu-id',
    },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'next/link': { __esModule: true, default: ({ children, ...props }) => React.createElement('a', props, children) },
    'next/navigation': { usePathname: () => '/beaches', notFound: () => { throw Error('NOT_FOUND'); } },
    '@/components/brand-mark': { BrandMark: () => null },
    '@/lib/media/gallery': { getPublicGalleryItem: async () => unavailable ? { ok: false, message: 'This media is not publicly available.' } : { ok: true, item: { id: 'sample', beachSlug: 'rincon', beachName: 'Rincón', mediaType: 'photo', photographerDisplayName: 'Synthetic', captureLocalDate: '2024-02-29', publicUrl: '/api/media/sample/content' } }, isValidCaptureLocalDate: value => value === '2024-02-29' },
    '@/lib/supabase/server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) },
    '@/components/media-report-form': { MediaReportForm: () => null },
  };
  function load(name) {
    if (name in boundary) return boundary[name];
    if (name in cache) return cache[name];
    const path = name.replace(/^@\//, 'src/');
    const file = resolve(path + (/\.tsx?$/.test(path) ? '' : existsSync(path + '.ts') ? '.ts' : '.tsx'));
    const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const mod = { exports: {} };
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require: load, Date, Intl, URL, URLSearchParams }, { filename: file });
    return cache[name] = mod.exports;
  }
  return { load, ref, getState: () => state };
}
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...React.Children.toArray(tree.props?.children).flatMap(nodes)];
}
function header(s) {
  const SiteHeader = s.load('@/components/site-header').SiteHeader;
  const tree = SiteHeader();
  const all = nodes(tree);
  return { tree, toggle: all.find(n => n.type === 'button'), menu: all.find(n => n.props?.id === 'menu-id') };
}
function keyEvent(key, defaultPrevented = false) {
  const e = { key, defaultPrevented, prevented: 0, preventDefault() { this.prevented += 1; this.defaultPrevented = true; } };
  return e;
}
function openWithFocusSpy() {
  const s = setup();
  const focus = { calls: 0 };
  header(s).toggle.props.onClick();
  assert.equal(s.getState(), true);
  const r = header(s);
  r.toggle.props.ref.current = { focus: () => { focus.calls += 1; } };
  return { s, focus, r };
}

test('header: toggle is wired to the controlled mobile menu with Menu/Close copy', () => {
  const s = setup();
  let r = header(s);
  assert.equal(r.tree.type, 'header');
  assert.equal(typeof r.tree.props.onKeyDown, 'function');
  assert.equal(r.toggle.props['aria-controls'], 'menu-id');
  assert.equal(r.toggle.props['aria-expanded'], false);
  assert.equal(r.menu.props.hidden, true);
  assert.equal(r.toggle.props.ref, s.ref, 'toggle receives the focus-restoration ref');
  assert.match(renderToStaticMarkup(r.tree), />Menu</);
  r.toggle.props.onClick();
  r = header(s);
  assert.equal(r.toggle.props['aria-expanded'], true);
  assert.equal(r.menu.props.hidden, false);
  const html = renderToStaticMarkup(r.tree);
  assert.match(html, />Close</);
  for (const href of ['/', '/beaches', '/photographers', '/sign-in']) assert.match(html, new RegExp(`href="${href}"`));
});

test('header: Escape while open closes menu and restores focus to the toggle', () => {
  const { s, focus, r } = openWithFocusSpy();
  const e = keyEvent('Escape');
  r.tree.props.onKeyDown(e);
  assert.equal(s.getState(), false);
  assert.equal(focus.calls, 1);
  assert.equal(e.prevented, 1);
  const after = header(s);
  assert.equal(after.toggle.props['aria-expanded'], false);
  assert.equal(after.menu.props.hidden, true);
});

test('header negative: Escape while closed is not intercepted and focus is not moved', () => {
  const s = setup();
  const focus = { calls: 0 };
  const r = header(s);
  r.toggle.props.ref.current = { focus: () => { focus.calls += 1; } };
  const e = keyEvent('Escape');
  r.tree.props.onKeyDown(e);
  assert.equal(s.getState(), false);
  assert.equal(focus.calls, 0);
  assert.equal(e.prevented, 0);
});

test('header negative: Escape already handled elsewhere does not close or steal focus', () => {
  const { s, focus, r } = openWithFocusSpy();
  r.tree.props.onKeyDown(keyEvent('Escape', true));
  assert.equal(s.getState(), true);
  assert.equal(focus.calls, 0);
});

test('header negative: other keys leave the open menu and focus alone', () => {
  const { s, focus, r } = openWithFocusSpy();
  for (const key of ['Enter', 'Tab', ' ', 'Esc ']) {
    const e = keyEvent(key);
    r.tree.props.onKeyDown(e);
    assert.equal(e.prevented, 0);
  }
  assert.equal(s.getState(), true);
  assert.equal(focus.calls, 0);
});

test('StatePanel keeps <p> title by default for every variant and renders h1 only on request', () => {
  const { StatePanel } = setup().load('@/components/state-panel');
  for (const variant of ['loading', 'empty', 'error']) {
    const html = renderToStaticMarkup(StatePanel({ variant, title: 'T', description: 'D' }));
    assert.match(html, /<p class="text-base font-medium[^"]*">T<\/p>/);
    assert.doesNotMatch(html, /<h1/);
  }
  const html = renderToStaticMarkup(StatePanel({ variant: 'error', title: 'T', titleAs: 'h1' }));
  assert.equal(html.match(/<h1\b/g)?.length, 1);
  assert.match(html, /<h1 class="text-base font-medium text-red-900">T<\/h1>/);
  assert.match(html, /role="alert"/);
});

for (const unavailable of [true, false]) test(`viewer unavailable=${unavailable} renders exactly one h1 and keeps back/date link`, async () => {
  const s = setup({ unavailable });
  const page = s.load('src/app/beaches/[slug]/media/[id]/page.tsx').default;
  const html = renderToStaticMarkup(await page({ params: Promise.resolve({ slug: 'rincon', id: 'sample' }), searchParams: Promise.resolve({ captureDate: '2024-02-29' }) }));
  assert.equal(html.match(/<h1\b/g)?.length, 1);
  assert.match(html, /href="\/beaches\/rincon\?captureDate=2024-02-29"/);
  if (unavailable) {
    assert.match(html, /<h1[^>]*>Media unavailable<\/h1>/);
    assert.match(html, /This media is not publicly available\./);
  } else assert.doesNotMatch(html, /Media unavailable/);
});

test('only the unavailable viewer opts StatePanel into h1', () => {
  const hits = [];
  const walk = dir => { for (const f of readdirSync(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f) && /titleAs=/.test(readFileSync(p, 'utf8'))) hits.push(p); } };
  walk('src');
  assert.deepEqual(hits, [join('src', 'app', 'beaches', '[slug]', 'media', '[id]', 'page.tsx')]);
});
