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

// HERO-70: the public header marks a primary link aria-current="page" only on the page
// it points at. Nested pages keep the section highlight without announcing the parent
// directory as the current page. The real site-header module is transpiled and rendered
// with only framework boundaries injected; pathnames and slugs are synthetic.
function renderHeader(pathname, { open = false } = {}) {
  const boundary = {
    react: {
      ...React,
      useState: initial => [open ?? initial, () => {}],
      useRef: () => ({ current: null }),
      useId: () => 'menu-id',
    },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'next/link': { __esModule: true, default: ({ children, ...props }) => React.createElement('a', props, children) },
    'next/navigation': { usePathname: () => pathname },
    '@/components/brand-mark': { BrandMark: () => null },
  };
  const cache = {};
  function load(name) {
    if (name in boundary) return boundary[name];
    if (name in cache) return cache[name];
    const path = name.replace(/^@\//, 'src/');
    const file = resolve(path + (/\.tsx?$/.test(path) ? '' : existsSync(path + '.ts') ? '.ts' : '.tsx'));
    const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const mod = { exports: {} };
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require: load }, { filename: file });
    return cache[name] = mod.exports;
  }
  const { SiteHeader } = load('@/components/site-header');
  return renderToStaticMarkup(React.createElement(SiteHeader));
}

// Returns the anchors inside the <nav aria-label="..."> landmark, in order.
function navLinks(html, label) {
  const start = html.indexOf(`<nav aria-label="${label}"`);
  assert.notEqual(start, -1, `${label} nav is rendered`);
  const end = html.indexOf('</nav>', start);
  const section = html.slice(start, end);
  return [...section.matchAll(/<a\b([^>]*)>([^<]*)<\/a>/g)].map(([, attrs, text]) => ({
    text,
    href: attrs.match(/href="([^"]*)"/)?.[1],
    current: attrs.match(/aria-current="([^"]*)"/)?.[1],
    highlighted: /\bbg-zinc-900 text-zinc-50\b/.test(attrs.match(/class="([^"]*)"/)?.[1] ?? ''),
  }));
}

function link(html, label, text) {
  const found = navLinks(html, label).find(l => l.text === text);
  assert.ok(found, `${label} nav has a ${text} link`);
  return found;
}

const NAVS = ['Primary', 'Mobile primary'];

test('directory: /beaches marks Beaches as the current page and highlights it in both headers', () => {
  const html = renderHeader('/beaches');
  for (const nav of NAVS) {
    const beaches = link(html, nav, 'Beaches');
    assert.equal(beaches.href, '/beaches');
    assert.equal(beaches.current, 'page', `${nav}: Beaches is the current page on /beaches`);
    assert.equal(beaches.highlighted, true, `${nav}: Beaches is highlighted on /beaches`);
    const others = navLinks(html, nav).filter(l => l.text !== 'Beaches');
    assert.deepEqual(others.filter(l => l.current).map(l => l.text), [], `${nav}: no other link is current`);
  }
});

for (const nested of ['/beaches/rincon', '/beaches/synthetic-point/media/00000000-0000-4000-8000-000000000001']) {
  test(`nested beach route ${nested}: Beaches stays highlighted but is not the current page`, () => {
    const html = renderHeader(nested);
    for (const nav of NAVS) {
      const beaches = link(html, nav, 'Beaches');
      assert.equal(beaches.current, undefined, `${nav}: no aria-current on Beaches at ${nested}`);
      assert.equal(beaches.highlighted, true, `${nav}: section highlight preserved at ${nested}`);
      assert.deepEqual(navLinks(html, nav).filter(l => l.current).map(l => l.text), [], `${nav}: no link claims ${nested}`);
    }
    assert.doesNotMatch(html, /aria-current="page"/, `no aria-current anywhere in the header at ${nested}`);
  });
}

test('lookalike path /beachesfoo neither highlights nor marks Beaches', () => {
  const html = renderHeader('/beachesfoo');
  for (const nav of NAVS) {
    const beaches = link(html, nav, 'Beaches');
    assert.equal(beaches.current, undefined);
    assert.equal(beaches.highlighted, false);
  }
});

test('other primary links keep exact-page aria-current: Home on /, Photographers on /photographers', () => {
  const home = renderHeader('/');
  const photographers = renderHeader('/photographers');
  for (const nav of NAVS) {
    assert.deepEqual(navLinks(home, nav).filter(l => l.current).map(l => l.text), ['Home']);
    assert.deepEqual(navLinks(photographers, nav).filter(l => l.current).map(l => l.text), ['Photographers']);
    assert.equal(link(home, nav, 'Home').highlighted, true);
    assert.equal(link(photographers, nav, 'Photographers').highlighted, true);
    assert.equal(link(home, nav, 'Beaches').highlighted, false);
  }
});

test('mobile menu markup is the same whether the menu is open or closed', () => {
  for (const path of ['/beaches', '/beaches/rincon']) {
    const closed = navLinks(renderHeader(path, { open: false }), 'Mobile primary');
    const opened = navLinks(renderHeader(path, { open: true }), 'Mobile primary');
    assert.deepEqual(opened, closed, `mobile links at ${path} do not depend on menu state`);
  }
});
