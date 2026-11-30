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
let result;
let calls;
let controls;
let deletions;
const owner = 'owner-sentinel';
const query = Object.fromEntries(['select', 'eq', 'order', 'limit'].map(method => [method, (...args) => {
  calls.push([method, ...args]);
  return method === 'limit' ? Promise.resolve(result) : query;
}]));
// Real page/panel SSR with fail-closed dependency boundaries; no backend proof.
const boundaries = {
  'react/jsx-runtime': require('react/jsx-runtime'),
  'next/link': { __esModule: true, default: ({ children, ...props }) => React.createElement('a', props, children) },
  '@/lib/auth/guards': { requireRolesOrRedirect: async (...args) => {
    calls.push(['guard', ...args]);
    return { userId: owner };
  } },
  '@/lib/supabase/server': { createClient: async () => ({ from: table => {
    calls.push(['from', table]);
    return query;
  } }) },
  '@/components/studio/media-moderation-controls': { MediaModerationControls: props => {
    controls.push(props);
    return React.createElement('span', null, 'Owner controls');
  } },
  '@/components/studio/delete-hidden-upload-form': { DeleteHiddenUploadForm: props => {
    deletions.push(props);
    return React.createElement('span', null, 'Delete hidden upload');
  } },
};
function load(name) {
  if (name in boundaries) return boundaries[name];
  if (cache.has(name)) return cache.get(name);
  assert.ok(name.startsWith('@/'), `Unexpected dependency: ${name}`);
  const base = fileURLToPath(new URL(`../src/${name.slice(2)}`, import.meta.url));
  const file = base + (existsSync(`${base}.ts`) ? '.ts' : '.tsx');
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require: load, Date }, { filename: file });
  cache.set(name, mod.exports);
  return mod.exports;
}
const Page = load('@/app/studio/media/page').default;
async function render(response) {
  result = response;
  calls = [];
  controls = [];
  deletions = [];
  const html = renderToStaticMarkup(await Page());
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['guard', 'signed-in-account', { nextPath: '/studio/media' }],
    ['from', 'media_assets'],
    ['select', 'id, media_type, visibility, moderation_status, status, capture_local_date, uploaded_at, storage_bucket, surf_drop_id, beaches(name), owner_media_publications(published_at,withdrawn_at,blocked)'],
    ['eq', 'photographer_id', owner],
    ['order', 'uploaded_at', { ascending: false }],
    ['limit', 100],
  ]);
  return html;
}

test('owned library distinguishes failed/empty reads and safely renders recovery and upload timestamps', async () => {
  const sentinels = ['SQL_SENTINEL', 'ID_SENTINEL', 'private/path/SENTINEL', 'DETAIL_SENTINEL'];
  const error = { message: sentinels[0], code: sentinels[1], details: sentinels[2], hint: sentinels[3] };
  for (const data of [null, [], [{ id: 'PARTIAL_ROW_SENTINEL' }]]) {
    const html = await render({ data, error });
    assert.match(html, /role="alert"/);
    assert.match(html, /Media library unavailable/);
    assert.match(html, /<form action="\/studio\/media" method="get"><button type="submit"[^>]*>Retry<\/button><\/form>/);
    assert.match(html, /href="\/studio"[^>]*>Back to studio<\/a>/);
    assert.doesNotMatch(html, /No media yet|Owner controls|PARTIAL_ROW_SENTINEL/);
    for (const sentinel of [...sentinels, owner]) assert.ok(!html.includes(sentinel));
    assert.equal(controls.length, 0);
  }
  const empty = await render({ data: [], error: null });
  assert.match(empty, /No media yet/);
  assert.doesNotMatch(empty, /role="alert"|Retry/);

  const publication = { published_at: '2026-11-15T12:00:00Z', withdrawn_at: null, blocked: false };
  const row = { id: 'media-fixture', media_type: 'photo', visibility: 'private', moderation_status: 'approved', status: 'ready', capture_local_date: '2026-11-15', uploaded_at: '2026-11-15T12:34:56+02:00', storage_bucket: 'media-private', surf_drop_id: 'drop-fixture', beaches: { name: 'Test Cove' }, owner_media_publications: publication };
  const populated = await render({ data: [row], error: null });
  assert.match(populated, /Test Cove/);
  assert.match(populated, /2026-11-15T10:34:56.000Z/);
  assert.match(populated, /href="\/studio\/drops\/drop-fixture"/);
  assert.doesNotMatch(populated, /No media yet|Retry|Upload time unavailable/);
  assert.deepEqual(JSON.parse(JSON.stringify(controls)), [{ mediaId: row.id, storageBucket: row.storage_bucket, ownerPublication: publication, visibility: row.visibility, moderationStatus: row.moderation_status, status: row.status }]);
  for (const uploaded_at of ['INVALID_DATE_SENTINEL', '', null, undefined]) {
    const html = await render({ data: [{ ...row, uploaded_at }], error: null });
    assert.match(html, /Upload time unavailable/);
    assert.match(html, /Owner controls/);
    assert.doesNotMatch(html, /INVALID_DATE_SENTINEL|1970-01-01|No media yet|Retry/);
  }
});

test('TES-3: only uploads hidden by moderation offer permanent deletion, bound to their own id', async () => {
  const row = { id: 'media-fixture', media_type: 'photo', visibility: 'private', moderation_status: 'approved', status: 'ready', capture_local_date: '2026-11-15', uploaded_at: '2026-11-15T12:34:56+02:00', storage_bucket: 'media-private', surf_drop_id: null, beaches: { name: 'Test Cove' }, owner_media_publications: null };
  const data = ['pending', 'approved', 'rejected', 'removed'].map(moderation_status => ({ ...row, id: `media-${moderation_status}`, moderation_status }));
  await render({ data, error: null });
  assert.deepEqual(JSON.parse(JSON.stringify(deletions)), [{ mediaId: 'media-removed' }]);
});
