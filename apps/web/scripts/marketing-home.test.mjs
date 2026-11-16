// Marketing homepage regression (feature: marketing-home).
// Runs the production `src/app/page.tsx` and every in-repo component it imports
// from source (TypeScript transpiled in-process) and renders them with
// react-dom/server. Only framework boundaries are stubbed, clearly labeled below.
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

function loadPage() {
  const cache = {};
  const boundary = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    // FRAMEWORK STUB: next/link renders a plain anchor with the same href/props.
    'next/link': { __esModule: true, default: ({ children, href, ...props }) => React.createElement('a', { href: String(href), ...props }, children) },
    // FRAMEWORK STUB: next/image renders a plain img (no optimizer).
    'next/image': { __esModule: true, default: ({ priority, ...props }) => React.createElement('img', props) },
  };
  function load(name) {
    if (name in boundary) return boundary[name];
    if (name in cache) return cache[name];
    if (!name.startsWith('@/')) throw Error(`Unexpected import in homepage tree: ${name}`);
    const path = name.replace(/^@\//, 'src/');
    const file = resolve(path + (existsSync(path + '.ts') ? '.ts' : '.tsx'));
    const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const mod = { exports: {} };
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require: load }, { filename: file });
    return (cache[name] = mod.exports);
  }
  return load('@/app/page');
}

const page = loadPage();
const html = renderToStaticMarkup(React.createElement(page.default));
const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const anchors = [...html.matchAll(/<a\b([^>]*)>(.*?)<\/a>/gs)].map(([, attrs, inner]) => ({
  href: /href="([^"]*)"/.exec(attrs)?.[1].replace(/&amp;/g, '&'),
  cls: /class="([^"]*)"/.exec(attrs)?.[1] ?? '',
  label: inner.replace(/<[^>]+>/g, '').trim(),
}));

test('one h1 states BeachHero identity and beach/date value', () => {
  const h1s = [...html.matchAll(/<h1\b[^>]*>(.*?)<\/h1>/gs)];
  assert.equal(h1s.length, 1);
  assert.match(text, /BeachHero/);
  assert.match(text, /beach/i);
  assert.match(text, /\bdate\b/i);
  assert.match(html, /src="\/brand\/beachhero-b\.png"/, 'approved B asset is rendered');
});

test('exactly one primary Open BeachHero CTA leads to /beaches', () => {
  const primary = anchors.filter((a) => a.cls.includes('bg-zinc-900'));
  assert.equal(primary.length, 1, `primary CTAs: ${JSON.stringify(primary)}`);
  assert.equal(primary[0].href, '/beaches');
  assert.equal(primary[0].label, 'Open BeachHero');
});

test('secondary upload path continues into existing Studio sign-in', () => {
  const upload = anchors.filter((a) => a.href === '/sign-in?next=/studio');
  assert.equal(upload.length, 1);
  assert.match(upload[0].label, /upload/i);
  assert.ok(!anchors.some((a) => /^\/onboarding\/role|^\/app\/sessions|^\/app\/claims|^\/rankings/.test(a.href ?? '')), 'no role/session/claims/ranking entry');
});

test('CTA buttons meet a 44px minimum target', () => {
  for (const a of anchors.filter((x) => x.href === '/beaches' && x.label === 'Open BeachHero' || x.href === '/sign-in?next=/studio')) {
    assert.match(a.cls, /min-h-11/, `${a.label} lacks min-h-11`);
    assert.match(a.cls, /focus-visible:outline/, `${a.label} lacks visible focus`);
  }
});

test('copy avoids backend-heavy or unverified claims', () => {
  for (const banned of [/moderation/i, /\bsessions?\b/i, /private match/i, /identity/i, /Your Footage/i, /automatic(ally)? (match|identif)/i, /app store|google play|download the app/i, /\bpay(ment|s)?\b|subscription/i, /guarantee/i, /permanently (deleted|removed)/i]) {
    assert.doesNotMatch(text, banned);
  }
});

test('explains how it works with manual beach/date, optional time and owner publication', () => {
  assert.match(html, /<h2\b[^>]*>How it works<\/h2>/);
  assert.match(text, /optional/i);
  assert.match(text, /time/i);
  assert.match(text, /publish/i);
  assert.match(text, /without an account|no account/i);
});

// Correction 1: legacy publication paths can still make media public without an
// owner-publication receipt, so the homepage must not promise publication only via Publish.
test('publication copy is a scoped Studio instruction, not an exclusivity guarantee', () => {
  assert.doesNotMatch(text, /\bonly (after|when|once|if) you (choose|select|click|press)?\s*Publish/i);
  assert.doesNotMatch(text, /\b(never|nothing) (appears?|goes|becomes?) public/i);
  assert.match(text, /Choose Publish in Studio/);
});

test('sample beaches keep the development sample disclosure', () => {
  if (/\/beaches\/[a-z-]+"/.test(html)) {
    assert.match(text, /sample/i);
    assert.match(text, /not a live production directory/i);
  }
});
