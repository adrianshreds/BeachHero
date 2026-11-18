// HERO-77: the /beaches introduction tells visitors how to find public photos
// and states what the directory never shows, instead of describing development,
// layout and routing. Loads the ACTUAL /beaches page (and its real search
// resolver, card and empty state) through a TS transpile + VM sandbox, with the
// beach catalog swapped for synthetic beaches. Only next/link, next/navigation
// and @/data/beaches are stubbed.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const INTRO =
  'Choose a beach to browse public photos, or narrow your search by capture date. This directory does not show private visits, GPS trails, or real-time attendance.';
const PRIVACY = 'This directory does not show private visits, GPS trails, or real-time attendance.';

const SYNTHETIC_BEACHES = [
  { id: 'synthetic_hero77_a', slug: 'synthetic-hero77-alpha-point', name: 'Synthetic Alpha Point', region: 'Test Region A', country: 'Testland', summary: 'Synthetic beach A.', highlights: [], status: 'active' },
  { id: 'synthetic_hero77_b', slug: 'synthetic-hero77-bravo-reef', name: 'Synthetic Bravo Reef', region: 'Test Region B', country: 'Testland', summary: 'Synthetic beach B.', highlights: [], status: 'coming_soon' },
];

function loadBeachesPage(catalog) {
  const loaded = {};
  const boundary = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'next/link': { __esModule: true, default: ({ href, children, ...props }) => React.createElement('a', { href, ...props }, children) },
    'next/navigation': { redirect: (url) => { throw Error('REDIRECT:' + url); }, notFound: () => { throw Error('NOT_FOUND'); } },
    '@/data/beaches': {
      getAllBeaches: () => [...catalog],
      getActiveBeaches: () => catalog.filter((b) => b.status === 'active'),
      getBeachBySlug: (slug) => catalog.find((b) => b.slug === slug),
      getBeachSlugs: () => catalog.map((b) => b.slug),
    },
  };
  function load(name) {
    if (name in boundary) return boundary[name];
    if (name in loaded) return loaded[name];
    assert.ok(name.startsWith('@/') && !name.includes('..'), `unexpected import ${name}`);
    const base = resolve('src/' + name.slice(2));
    const file = existsSync(base + '.ts') ? base + '.ts' : base + '.tsx';
    const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const mod = { exports: {} };
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require: load, Date, Intl, URL, URLSearchParams, console }, { filename: file, timeout: 1000 });
    return (loaded[name] = mod.exports);
  }
  return load('@/app/beaches/page').default;
}

async function render(catalog, query = {}) {
  const page = loadBeachesPage(catalog);
  try {
    return { html: renderToStaticMarkup(await page({ searchParams: Promise.resolve(query) })), redirect: null };
  } catch (error) {
    const m = /^REDIRECT:(.*)$/.exec(error?.message ?? '');
    if (!m) throw error;
    return { html: '', redirect: m[1] };
  }
}

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const textOf = (html) => decode(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
// The introduction is the first paragraph after the page heading.
const introOf = (html) => /<h1[^>]*>[\s\S]*?<\/h1>\s*<p[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1];
const hrefs = (html) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => decode(m[1]));

test('/beaches introduction explains how to find public photos and states the privacy limits', async () => {
  const { html } = await render(SYNTHETIC_BEACHES);
  assert.match(html, /<h1[^>]*>\s*Surf beach directory\s*<\/h1>/, 'heading unchanged');
  const intro = introOf(html);
  assert.ok(intro !== undefined, 'introduction paragraph rendered under the heading');
  assert.equal(textOf(intro), INTRO);
  assert.ok(textOf(intro).endsWith(PRIVACY), 'privacy statement is part of the introduction');
  assert.equal(textOf(html).split(PRIVACY).length - 1, 1, 'privacy statement rendered exactly once');
});

test('/beaches introduction no longer describes development, layout or routing', async () => {
  const intro = textOf(introOf((await render(SYNTHETIC_BEACHES)).html) ?? '');
  for (const old of [/development/i, /layout/i, /routing/i, /static sample/i, /production directory/i, /Supported spots/i]) {
    assert.doesNotMatch(intro, old);
  }
});

test('/beaches still renders the search form and a card link for each beach', async () => {
  const { html, redirect } = await render(SYNTHETIC_BEACHES);
  assert.equal(redirect, null);
  assert.match(html, /<form[^>]*role="search"/);
  const names = [...html.matchAll(/name="([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(names, ['beach', 'captureDate'], 'search controls unchanged');
  for (const beach of SYNTHETIC_BEACHES) {
    assert.match(html, new RegExp(`<option value="${beach.slug}"`));
    assert.ok(hrefs(html).includes(`/beaches/${beach.slug}`), `${beach.name}: card link kept`);
  }
  assert.doesNotMatch(html, /No beaches listed/);
});

test('/beaches still shows the empty state with the same introduction when the catalog is empty', async () => {
  const { html } = await render([]);
  assert.equal(textOf(introOf(html) ?? ''), INTRO);
  assert.match(html, /No beaches listed/);
});

test('/beaches search still redirects to the chosen beach route', async () => {
  const [beach] = SYNTHETIC_BEACHES;
  const r = await render(SYNTHETIC_BEACHES, { beach: beach.slug, captureDate: '2024-02-29' });
  assert.equal(r.redirect, `/beaches/${beach.slug}?captureDate=2024-02-29`);
});
