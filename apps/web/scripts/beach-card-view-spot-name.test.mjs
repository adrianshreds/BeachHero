// HERO-76: each BeachCard "View spot" link needs an accessible name that includes
// its beach, so the directory's card actions are not all announced identically.
// Loads the ACTUAL BeachCard through a TS transpile + VM sandbox and renders two
// synthetic beaches. Only next/link is stubbed (to a plain <a>).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function loadBeachCard() {
  const boundary = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'next/link': { __esModule: true, default: ({ href, children, ...props }) => React.createElement('a', { href, ...props }, children) },
  };
  const file = resolve('src/components/beach-card.tsx');
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require: (name) => {
      // Type-only imports are erased by transpile; anything else is unexpected.
      assert.ok(name in boundary, `unexpected import ${name}`);
      return boundary[name];
    },
  }, { filename: file });
  return mod.exports.BeachCard;
}

const SYNTHETIC_BEACHES = [
  { id: 'synthetic_hero76_a', slug: 'synthetic-hero76-alpha-point', name: 'Synthetic Alpha Point', region: 'Test Region A', country: 'Testland', summary: 'Synthetic card A.', highlights: [], status: 'active' },
  { id: 'synthetic_hero76_b', slug: 'synthetic-hero76-bravo-reef', name: 'Synthetic Bravo Reef', region: 'Test Region B', country: 'Testland', summary: 'Synthetic card B.', highlights: [], status: 'coming_soon' },
];

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const textOf = (html) => decode(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
const visibleTextOf = (html) => textOf(html.replace(/<span class="sr-only">[\s\S]*?<\/span>/g, ''));

// Every link whose visible text is "View spot", with its href, computed name and attributes.
function viewSpotLinks(html) {
  return [...html.matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)]
    .map(([, attrs, inner]) => ({
      attrs,
      href: decode(/href="([^"]*)"/.exec(attrs)?.[1] ?? ''),
      visible: visibleTextOf(inner),
      name: textOf(inner),
    }))
    .filter((link) => link.visible === 'View spot');
}

test('each View spot link keeps its visible text and destination, and names its beach', () => {
  const BeachCard = loadBeachCard();
  for (const beach of SYNTHETIC_BEACHES) {
    const html = renderToStaticMarkup(React.createElement(BeachCard, { beach }));
    const links = viewSpotLinks(html);
    assert.equal(links.length, 1, `${beach.name}: exactly one View spot link`);
    const [link] = links;
    assert.equal(link.href, `/beaches/${beach.slug}`, `${beach.name}: destination unchanged`);
    assert.equal(link.visible, 'View spot', `${beach.name}: visible text unchanged`);
    assert.doesNotMatch(link.attrs, /aria-label|aria-labelledby/, 'name comes from link content, not an override');
    assert.equal(link.name, `View spot: ${beach.name}`, `${beach.name}: accessible name includes the beach`);
  }
});

test('two cards rendered together expose distinct View spot names and hrefs', () => {
  const BeachCard = loadBeachCard();
  const html = renderToStaticMarkup(
    React.createElement('div', null, SYNTHETIC_BEACHES.map((beach) => React.createElement(BeachCard, { key: beach.id, beach }))),
  );
  const links = viewSpotLinks(html).map(({ name, href }) => [name, href]);
  assert.deepEqual(links, [
    ['View spot: Synthetic Alpha Point', '/beaches/synthetic-hero76-alpha-point'],
    ['View spot: Synthetic Bravo Reef', '/beaches/synthetic-hero76-bravo-reef'],
  ]);
});
