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
