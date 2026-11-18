// HERO-75: the missing beach page must not call the directory a "sample".
// Loads the ACTUAL beach detail route, catalog and not-found boundary through a
// TS transpile + VM sandbox. Only framework/backend boundaries are injected; the
// gallery backend throws if touched so an unknown slug can never reach it.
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
const UNKNOWN_SLUG = 'synthetic-hero75-unknown-beach';

function setup() {
  const backend = [];
  const cache = {};
  const boundary = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'next/link': { __esModule: true, default: ({ href, children, ...props }) => React.createElement('a', { href, ...props }, children) },
    'next/navigation': { notFound: () => { throw Error('NOT_FOUND'); } },
    '@/components/public-gallery': { PublicGallery: () => { throw Error('gallery_must_not_render_for_unknown_slug'); } },
    '@/lib/media/gallery': {
      isValidCaptureLocalDate: () => false,
      listPublicGalleryForBeach: async () => { backend.push('listPublicGalleryForBeach'); throw Error('backend_forbidden_for_unknown_slug'); },
    },
  };
  function load(name) {
    if (name in boundary) return boundary[name];
    if (name in cache) return cache[name];
    const path = name.replace(/^@\//, 'src/');
    assert.ok(path.startsWith('src/') && !path.includes('..'), `unexpected import ${name}`);
    const file = resolve(path + (/\.tsx?$/.test(path) ? '' : existsSync(resolve(path + '.ts')) ? '.ts' : '.tsx'));
    const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const mod = { exports: {} };
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require: load, Promise, URL, URLSearchParams }, { filename: file });
    return cache[name] = mod.exports;
  }
  return { load, backend };
}

test('synthetic unknown slug is absent from the catalog and keeps existing not-found handling', async () => {
  const s = setup();
  assert.equal(s.load('@/data/beaches').getBeachBySlug(UNKNOWN_SLUG), undefined);
  const route = s.load('@/app/beaches/[slug]/page.tsx');
  const meta = await route.generateMetadata({ params: Promise.resolve({ slug: UNKNOWN_SLUG }) });
  assert.equal(meta.title, 'Beach not found');
  await assert.rejects(
    route.default({ params: Promise.resolve({ slug: UNKNOWN_SLUG }), searchParams: Promise.resolve({}) }),
    /NOT_FOUND/,
  );
  assert.deepEqual(s.backend, [], 'unknown slug must not query the gallery backend');
});

test('missing beach page renders directory copy without sample wording and both recovery links', () => {
  const NotFound = setup().load('@/app/beaches/[slug]/not-found.tsx').default;
  const html = renderToStaticMarkup(React.createElement(NotFound));
  assert.match(html, /<h1[^>]*>\s*Beach not found\s*<\/h1>/);
  assert.match(html, /This beach isn’t in the directory\./);
  assert.doesNotMatch(html, /sample/i, 'missing beach page must not call the directory a sample');
  const links = [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map(([, href, label]) => [label.trim(), href]);
  assert.deepEqual(links, [['Beach directory', '/beaches'], ['Home', '/']]);
});
