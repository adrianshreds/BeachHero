import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// HERO-79: public gallery photo links that share beach, credit and date must still
// have distinct, readable accessible names. The real gallery, preview and navigation
// modules are transpiled and rendered; only Next's Link and backend clients are
// stubbed. All media ids, names and dates are synthetic.
const require = createRequire(import.meta.url);
const ts = require('typescript');
const cache = new Map();
const blocked = () => { throw new Error('Backend access is forbidden in this presentation test'); };
const boundaries = {
  react: React,
  'react/jsx-runtime': require('react/jsx-runtime'),
  'next/link': { __esModule: true, default: ({ children, ...props }) => React.createElement('a', props, children) },
  'server-only': {},
  '@/lib/supabase/server': { createClient: blocked },
  '@/lib/supabase/admin': { createAdminClient: blocked },
};
function load(name) {
  if (name in boundaries) return boundaries[name];
  if (cache.has(name)) return cache.get(name);
  assert.ok(name.startsWith('@/'), `Unexpected module: ${name}`);
  const base = fileURLToPath(new URL(`../src/${name.slice(2)}`, import.meta.url));
  const file = base + (existsSync(`${base}.ts`) ? '.ts' : '.tsx');
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require: load, Date, Intl, URL, URLSearchParams }, { filename: file });
  cache.set(name, mod.exports);
  return mod.exports;
}
const { PublicGallery } = load('@/components/public-gallery');

const ID_A = '00000000-0000-4000-8000-0000000000a1';
const ID_B = '00000000-0000-4000-8000-0000000000b2';
const ID_V = '00000000-0000-4000-8000-0000000000c3';
const photo = (id) => ({
  id,
  beachSlug: 'rincon',
  beachName: 'Rincón',
  mediaType: 'photo',
  photographerDisplayName: 'QA Camera',
  captureLocalDate: '2026-11-17',
  publicUrl: `/api/media/${id}/content`,
});

function render(items, captureLocalDate) {
  return renderToStaticMarkup(React.createElement(PublicGallery, {
    beachName: 'Rincón', beachSlug: 'rincon', captureLocalDate, result: { ok: true, items },
  }));
}
function links(html) {
  return [...html.matchAll(/<a\b([^>]*)>/g)].map(([, attrs]) => ({
    href: attrs.match(/href="([^"]*)"/)?.[1].replace(/&amp;/g, '&'),
    name: attrs.match(/aria-label="([^"]*)"/)?.[1],
  }));
}
// Visible text only: strip tags and attributes so aria-label changes can't leak in.
function visibleText(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

test('two Rincón photos with the same credit and date get distinct, positioned names', () => {
  const html = render([photo(ID_A), photo(ID_B)]);
  const all = links(html);
  assert.equal(all.length, 2);
  assert.deepEqual(all.map(l => l.name), [
    'View photo at Rincón by QA Camera on Nov 17, 2026 (1 of 2)',
    'View photo at Rincón by QA Camera on Nov 17, 2026 (2 of 2)',
  ]);
  assert.notEqual(all[0].name, all[1].name);
  assert.deepEqual(all.map(l => l.href), [`/beaches/rincon/media/${ID_A}`, `/beaches/rincon/media/${ID_B}`]);
});

test('names follow gallery order and hrefs keep the date filter', () => {
  const html = render([photo(ID_B), photo(ID_A)], '2026-11-17');
  const all = links(html);
  assert.deepEqual(all.map(l => l.href), [
    `/beaches/rincon/media/${ID_B}?captureDate=2026-11-17`,
    `/beaches/rincon/media/${ID_A}?captureDate=2026-11-17`,
  ]);
  assert.match(all[0].name, /\(1 of 2\)$/);
  assert.match(all[1].name, /\(2 of 2\)$/);
});

test('mixed gallery counts every item and keeps media type in each name', () => {
  const video = { ...photo(ID_V), mediaType: 'video' };
  const names = links(render([photo(ID_A), video, photo(ID_B)])).map(l => l.name);
  assert.deepEqual(names, [
    'View photo at Rincón by QA Camera on Nov 17, 2026 (1 of 3)',
    'View video at Rincón by QA Camera on Nov 17, 2026 (2 of 3)',
    'View photo at Rincón by QA Camera on Nov 17, 2026 (3 of 3)',
  ]);
  assert.equal(new Set(names).size, names.length);
});

test('a single photo is named 1 of 1 and visible card text has no position', () => {
  const single = render([photo(ID_A)]);
  assert.equal(links(single)[0].name, 'View photo at Rincón by QA Camera on Nov 17, 2026 (1 of 1)');
  const pair = render([photo(ID_A), photo(ID_B)]);
  assert.doesNotMatch(visibleText(pair), /\bof 2\b|\(1|\(2/);
  assert.equal((visibleText(pair).match(/QA Camera/g) ?? []).length, 2);
  assert.equal((visibleText(pair).match(/Nov 17, 2026/g) ?? []).length, 2);
});
