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
const item = { id: 'sample', beachSlug: 'rincon', beachName: 'Rincón', mediaType: 'photo', photographerDisplayName: 'Synthetic'.repeat(80), captureLocalDate: '2024-02-29', publicUrl: '/api/media/sample/content' };
// Only framework/server boundaries are injected. Components and navigation run from source.
function setup({ hooks = false, unavailable = false, mediaType = 'photo' } = {}) {
  let state;
  const cache = {};
  const boundary = {
    react: hooks ? { ...React, useState: initial => { state ??= initial; return [state, next => { state = typeof next === 'function' ? next(state) : next; }]; } } : React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'next/link': { __esModule: true, default: ({ children, ...props }) => React.createElement('a', props, children) },
    'next/navigation': { notFound: () => { throw Error('NOT_FOUND'); } },
    '@/lib/media/gallery': { getPublicGalleryItem: async () => unavailable ? { ok: false, message: 'This media is not publicly available.' } : { ok: true, item: { ...item, mediaType } }, isValidCaptureLocalDate: value => value === '2024-02-29' },
    '@/lib/supabase/server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) },
    '@/components/media-report-form': { MediaReportForm: () => { throw Error('Guest must not render report form'); } },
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
  return { load };
}
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...React.Children.toArray(tree.props?.children).flatMap(nodes)];
}
const props = { src: item.publicUrl, mediaType: 'photo', description: 'Photo at Rincón by Synthetic on Feb 29, 2024' };
for (const mediaType of ['photo', 'video']) test(`${mediaType}: actual handlers distinguish initial, loaded and failed bytes`, () => {
  const s = setup({ hooks: true });
  const Preview = s.load('@/components/public-media-preview').PublicMediaPreview;
  const render = () => Preview({ ...props, mediaType });
  let tree = render();
  assert.match(renderToStaticMarkup(tree), /Loading (photo|video information)/);
  let media = nodes(tree).find(n => n.type === (mediaType === 'photo' ? 'img' : 'video'));
  assert.ok(media);
  if (mediaType === 'video') {
    assert.equal(media.props.controls, true);
    assert.equal(media.props.playsInline, true);
    assert.equal(media.props.preload, 'metadata');
    assert.equal(media.props['aria-label'], props.description);
    assert.equal(media.props.autoPlay, undefined);
    assert.equal(media.props.controlsList, undefined, 'download policy unchanged');
    media.props.onLoadedMetadata();
  } else media.props.onLoad();
  assert.doesNotMatch(renderToStaticMarkup(render()), /Loading/);
  media.props.onError();
  tree = render();
  assert.match(renderToStaticMarkup(tree), /could not be loaded/);
  assert.doesNotMatch(renderToStaticMarkup(tree), /Loading/);
  assert.equal(nodes(tree).filter(n => n.type === 'img' || n.type === 'video').length, 0);
  // A late ready event must not erase a byte failure.
  if (mediaType === 'video') media.props.onLoadedMetadata(); else media.props.onLoad();
  assert.match(renderToStaticMarkup(render()), /could not be loaded/);
});
test('thumbnail failure remains a single keyboard-operable detail link with capture context', () => {
  const s = setup();
  const Gallery = s.load('@/components/public-gallery').PublicGallery;
  const html = renderToStaticMarkup(React.createElement(Gallery, { beachName: 'Rincón', beachSlug: 'rincon', captureLocalDate: '2024-02-29', result: { ok: true, items: [item] } }));
  assert.match(html, /aria-label="View photo at Rincón by Synthetic/);
  assert.match(html, /href="\/beaches\/rincon\/media\/sample\?captureDate=2024-02-29"/);
  assert.match(html, /min-w-0/);
  assert.match(html, /focus-visible:outline/);
  assert.equal((html.match(/<a /g) ?? []).length, 1);
  assert.doesNotMatch(html, /<button|tabindex="-1"/);
});
test('thumbnail video never creates nested playback controls', () => {
  const s = setup({ hooks: true });
  const Preview = s.load('@/components/public-media-preview').PublicMediaPreview;
  const tree = Preview({ ...props, mediaType: 'video', thumbnail: true });
  const video = nodes(tree).find(n => n.type === 'video');
  assert.equal(video.props.controls, false);
  assert.equal(video.props.tabIndex, -1);
  video.props.onError();
  const html = renderToStaticMarkup(Preview({ ...props, mediaType: 'video', thumbnail: true }));
  assert.match(html, /Preview unavailable/);
  assert.doesNotMatch(html, /<video|Loading/);
});
for (const unavailable of [false, true]) test(`guest detail and unavailable=${unavailable} preserve date/back navigation`, async () => {
  const s = setup({ unavailable });
  const page = s.load('src/app/beaches/[slug]/media/[id]/page.tsx').default;
  const html = renderToStaticMarkup(await page({ params: Promise.resolve({ slug: 'rincon', id: 'sample' }), searchParams: Promise.resolve({ captureDate: '2024-02-29' }) }));
  assert.match(html, /href="\/beaches\/rincon\?captureDate=2024-02-29"/);
  assert.match(html, /focus-visible:outline/);
  assert.match(html, /break-words/);
  if (unavailable) { assert.match(html, /Media unavailable/); assert.doesNotMatch(html, /<img|<video/); }
  else { assert.match(html, /<img/); assert.match(html, /Sign in to report/); }
});

for (const mediaType of ['photo', 'video']) {
  for (const failed of [false, true]) test(`${mediaType}: cached completion before hydration, failed=${failed}`, () => {
    const s = setup({ hooks: true });
    const Preview = s.load('@/components/public-media-preview').PublicMediaPreview;
    const render = () => Preview({ ...props, mediaType });
    const media = nodes(render()).find(n => n.type === (mediaType === 'photo' ? 'img' : 'video'));
    media.props.ref(mediaType === 'photo' ? { complete: true, naturalWidth: failed ? 0 : 640 } : { error: failed ? {} : null, readyState: 1 });
    const html = renderToStaticMarkup(render());
    assert.doesNotMatch(html, /Loading/);
    if (failed) assert.match(html, /could not be loaded/);
    else assert.doesNotMatch(html, /could not be loaded/);
  });
}
test('actual guest video detail exposes named native controls and video credit', async () => {
  const s = setup({ mediaType: 'video' });
  const page = s.load('src/app/beaches/[slug]/media/[id]/page.tsx').default;
  const html = renderToStaticMarkup(await page({ params: Promise.resolve({ slug: 'rincon', id: 'sample' }), searchParams: Promise.resolve({}) }));
  assert.match(html, /<video[^>]*controls=""[^>]*playsInline=""/);
  assert.match(html, /aria-label="Published public video at Rincon/);
  assert.match(html, /Video credit:/);
  assert.doesNotMatch(html, /Photo credit:|autoPlay|controlsList|tabindex="-1"/);
});

// HERO-51: search context (beach, capture date, page) survives gallery → viewer → back.
for (const mediaType of ['photo', 'video']) for (const unavailable of [false, true]) test(`HERO-51 ${mediaType} unavailable=${unavailable}: page-two viewer returns to same beach/date/page`, async () => {
  const s = setup({ unavailable, mediaType });
  const page = s.load('src/app/beaches/[slug]/media/[id]/page.tsx').default;
  const html = renderToStaticMarkup(await page({ params: Promise.resolve({ slug: 'rincon', id: 'sample' }), searchParams: Promise.resolve({ captureDate: '2024-02-29', page: '2' }) }));
  const back = /href="\/beaches\/rincon\?captureDate=2024-02-29&amp;page=2"/g;
  assert.ok((html.match(back) ?? []).length >= 2, 'breadcrumb and explicit return action keep page two');
  assert.match(html, /Back to search results/);
  assert.doesNotMatch(html, /href="\/beaches\/rincon(\?captureDate=2024-02-29)?"/, 'no return link drops the page');
  if (unavailable) assert.match(html, /Media unavailable/);
  else assert.match(html, /sign-in\?next=%2Fbeaches%2Frincon%2Fmedia%2Fsample%3FcaptureDate%3D2024-02-29%26page%3D2%26report%3D1/);
});
test('HERO-51 navigation ignores malformed, repeated or out-of-range pages', () => {
  const nav = setup().load('@/lib/media/public-navigation');
  for (const bad of [undefined, '', '0', '1', '-2', '2.5', '02', 'abc', ['2', '3'], '501', '9999', 2.5]) {
    assert.equal(nav.publicMediaNavigation('rincon', 'sample', '2024-02-29', bad).beachHref, '/beaches/rincon?captureDate=2024-02-29', String(bad));
  }
  assert.equal(nav.publicGalleryHref('rincon', undefined, 3), '/beaches/rincon?page=3');
  assert.equal(nav.parseGalleryPage('500'), 500);
});
test('HERO-51 page-two gallery links carry page and offer previous/next', () => {
  const Gallery = setup().load('@/components/public-gallery').PublicGallery;
  const html = renderToStaticMarkup(React.createElement(Gallery, { beachName: 'Rincón', beachSlug: 'rincon', captureLocalDate: '2024-02-29', page: 2, hasNextPage: true, result: { ok: true, items: [item] } }));
  assert.match(html, /href="\/beaches\/rincon\/media\/sample\?captureDate=2024-02-29&amp;page=2"/);
  assert.match(html, /href="\/beaches\/rincon\?captureDate=2024-02-29"[^>]*rel="prev"/);
  assert.match(html, /href="\/beaches\/rincon\?captureDate=2024-02-29&amp;page=3"[^>]*rel="next"/);
  const empty = renderToStaticMarkup(React.createElement(Gallery, { beachName: 'Rincón', beachSlug: 'rincon', page: 4, result: { ok: true, items: [] } }));
  assert.match(empty, /No more public media/);
  assert.match(empty, /href="\/beaches\/rincon"/);
});
function loadBeachPage(calls, rows) {
  const s = setup();
  {
    const gallery = { listPublicGalleryForBeach: async (slug, opts) => { calls.push(opts); return { ok: true, items: rows }; }, isValidCaptureLocalDate: v => v === '2024-02-29' };
    const boundaryLoad = name => name === '@/lib/media/gallery' ? gallery : s.load(name);
    const file = resolve('src/app/beaches/[slug]/page.tsx');
    const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const mod = { exports: {} };
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require: boundaryLoad, Date, Intl, URL, URLSearchParams }, { filename: file });
    return mod.exports.default;
  }
}
test('HERO-51 beach page requests one extra row and trims to the page size', async () => {
  const calls = [];
  const rows = Array.from({ length: 25 }, (_, i) => ({ ...item, id: `s${i}` }));
  const page = loadBeachPage(calls, rows);
  const html = renderToStaticMarkup(await page({ params: Promise.resolve({ slug: 'rincon' }), searchParams: Promise.resolve({ captureDate: '2024-02-29', page: '2' }) }));
  assert.equal(JSON.stringify(calls), JSON.stringify([{ captureLocalDate: '2024-02-29', offset: 24, limit: 25 }]));
  assert.equal((html.match(/\/beaches\/rincon\/media\/s\d+\?captureDate=2024-02-29&amp;page=2/g) ?? []).length, 24);
  assert.match(html, /rel="next"/);
});

test('HERO-51 last addressable page never offers a Next that resets to page 1', async () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ ...item, id: `s${i}` }));
  const calls = [];
  const page = loadBeachPage(calls, rows);
  const last = renderToStaticMarkup(await page({ params: Promise.resolve({ slug: 'rincon' }), searchParams: Promise.resolve({ page: '500' }) }));
  assert.equal(calls[0].offset, 499 * 24);
  assert.doesNotMatch(last, /rel="next"/);
  assert.doesNotMatch(last, /page=501/);
  assert.match(last, /href="\/beaches\/rincon\?page=499"[^>]*rel="prev"/);
  assert.match(last, /Page 500/);
  const before = renderToStaticMarkup(await page({ params: Promise.resolve({ slug: 'rincon' }), searchParams: Promise.resolve({ page: '499' }) }));
  assert.match(before, /href="\/beaches\/rincon\?page=500"[^>]*rel="next"/);
  // Component-level guard too, in case a caller passes hasNextPage at the cap.
  const Gallery = setup().load('@/components/public-gallery').PublicGallery;
  const html = renderToStaticMarkup(React.createElement(Gallery, { beachName: 'Rincón', beachSlug: 'rincon', page: 500, hasNextPage: true, result: { ok: true, items: [item] } }));
  assert.doesNotMatch(html, /rel="next"|page=501/);
});
