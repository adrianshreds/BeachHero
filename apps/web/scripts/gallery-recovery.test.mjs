import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const cache = new Map();
const blocked = () => { throw new Error('Backend access is forbidden in this presentation test'); };
// Framework-only Link/marker stubs and fail-closed transport boundaries.
// Gallery, panels, preview, navigation and date validation execute production source.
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
const beachSlug = 'cove / north?&';
const beachPath = `/beaches/${encodeURIComponent(beachSlug)}`;
const baseProps = { beachName: 'Test Cove', beachSlug, result: { ok: true, items: [] } };
function render(props = {}) {
  const tree = PublicGallery({ ...baseProps, ...props });
  return { tree, html: renderToStaticMarkup(tree) };
}
// Inspect actual React element props, including StatePanel's action slot, in
// addition to rendering the complete production tree through React DOM server.
function nodes(tree) {
  if (!React.isValidElement(tree)) return [];
  return [tree, ...React.Children.toArray(tree.props.children).flatMap(nodes), ...nodes(tree.props.action)];
}
test('filtered empty results offer an adjacent clear-date link for the encoded beach', () => {
  const { tree, html } = render({ captureLocalDate: '2024-02-29' });
  const panel = nodes(tree).find(n => n.props.title === 'No public media for this date');
  assert.ok(panel?.props.action, 'Empty state must provide an adjacent action');
  assert.equal(panel.props.action.props.href, beachPath);
  assert.equal(panel.props.action.props.children, 'Show all dates');
  assert.match(html, /role="status"/);
  assert.match(html, /2024-02-29/);
  assert.doesNotMatch(html, /Try again|Browse other beaches/);
});
test('beach-wide empty results link to other beaches without implying professional capture', () => {
  const { tree, html } = render();
  const panel = nodes(tree).find(n => n.props.title === 'No public media yet');
  assert.ok(panel?.props.action, 'Beach-wide empty state must provide an adjacent action');
  assert.equal(panel.props.action.props.href, '/beaches');
  assert.equal(panel.props.action.props.children, 'Browse other beaches');
  assert.doesNotMatch(html, /Show all dates|Try again|photographers publish/i);
});
for (const date of ['2024-02-29', undefined, '2023-02-29', '2024-02-30', 'bad?captureDate=2024-01-01', '']) {
  test(`unavailable results retry through a native GET with safe date context: ${String(date)}`, () => {
    const { tree, html } = render({ captureLocalDate: date, result: { ok: false, items: [], message: 'Public gallery could not be loaded.' } });
    const form = nodes(tree).find(n => n.type === 'form');
    assert.ok(form, 'Retry must be a native form, not a same-href Next Link');
    assert.equal(form.props.method.toLowerCase(), 'get');
    assert.equal(form.props.action, beachPath);
    assert.equal(form.props.onSubmit, undefined, 'No interception of normal document GET');
    const controls = nodes(form);
    const button = controls.find(n => n.type === 'button');
    assert.equal(button?.props.type, 'submit');
    assert.equal(button.props.children, 'Try again');
    assert.ok(!button.props.disabled);
    const inputs = controls.filter(n => n.type === 'input');
    const query = new URLSearchParams();
    for (const input of inputs) {
      assert.equal(input.props.type, 'hidden');
      query.append(input.props.name, input.props.value);
    }
    // Offline native-GET serialization check; this is not a browser/HTTP test.
    assert.equal(query.toString(), date === '2024-02-29' ? 'captureDate=2024-02-29' : '');
    assert.match(html, /<form[^>]*method="get"/);
    assert.match(html, /role="alert"/);
    assert.doesNotMatch(html, /Show all dates|Browse other beaches/);
  });
}
test('invalid selected dates do not produce filtered-empty guidance or unsafe links', () => {
  const { tree, html } = render({ captureLocalDate: 'bad?private=1' });
  const panel = nodes(tree).find(n => n.props.title === 'No public media yet');
  assert.equal(panel?.props.action?.props.href, '/beaches');
  assert.doesNotMatch(html, /bad\?|Show all dates/);
});
test('published-footage introduction contains no retired private matching claims', () => {
  const { html } = render();
  assert.match(html, /Published photos and videos for Test Cove/);
  assert.doesNotMatch(html, /private match|identity|session|scoring/i);
});
test('populated photo/video cards retain previews, credit and detail return context only', () => {
  const items = ['photo', 'video'].map(mediaType => ({
    id: `${mediaType}/sample`, beachName: 'Test Cove', beachSlug, mediaType,
    photographerDisplayName: `${mediaType} contributor`, captureLocalDate: '2024-02-29',
    publicUrl: `/api/media/${mediaType}/content`, widthPx: null, heightPx: null, durationSeconds: null,
  }));
  const { tree, html } = render({ captureLocalDate: '2024-02-29', result: { ok: true, items } });
  const links = nodes(tree).filter(n => n.props.href);
  assert.equal(links.length, 2);
  for (const [index, item] of items.entries()) {
    assert.equal(links[index].props.href, `${beachPath}/media/${encodeURIComponent(item.id)}?captureDate=2024-02-29`);
    assert.equal(links[index].props['aria-label'], `View ${item.mediaType} at Test Cove by ${item.photographerDisplayName} on Feb 29, 2024 (${index + 1} of ${items.length})`);
    assert.ok(html.includes(item.photographerDisplayName));
    assert.ok(html.includes(`src="${item.publicUrl}"`));
  }
  assert.match(html, /<img /);
  assert.match(html, /<video /);
  assert.doesNotMatch(html, /Show all dates|Browse other beaches|Try again|<form|<button/);
});
