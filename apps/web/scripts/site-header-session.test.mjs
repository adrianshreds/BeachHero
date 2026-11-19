import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const require = createRequire(import.meta.url);
const ts = require('typescript');

// Shared header session state: guests see "Sign in"; signed-in accounts see the
// account links they may open plus "Sign out", in the desktop and mobile menus,
// on public and protected pages. The real modules are transpiled; only framework
// boundaries (React hooks, next/link, next/navigation, the Supabase server
// client) are injected. Accounts, ids and roles are synthetic.

function makeLoader(boundary) {
  const cache = {};
  function fileFor(name, fromDir) {
    const base = name.startsWith('@/') ? resolve(name.replace(/^@\//, 'src/')) : resolve(fromDir, name);
    if (/\.tsx?$/.test(base)) return base;
    return existsSync(base + '.ts') ? base + '.ts' : base + '.tsx';
  }
  function load(name, fromDir = resolve('src')) {
    if (name in boundary) return boundary[name];
    const file = fileFor(name, fromDir);
    if (file in cache) return cache[file];
    const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const mod = { exports: {} };
    cache[file] = mod.exports;
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require: n => load(n, dirname(file)) }, { filename: file });
    return cache[file] = mod.exports;
  }
  return load;
}

const SIGN_OUT = async () => {};

function renderHeader(pathname, account) {
  const load = makeLoader({
    react: { ...React, useState: initial => [initial, () => {}], useRef: () => ({ current: null }), useId: () => 'menu-id' },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'next/link': { __esModule: true, default: ({ children, ...props }) => React.createElement('a', props, children) },
    'next/navigation': { usePathname: () => pathname },
    '@/components/brand-mark': { BrandMark: () => null },
  });
  const { SiteHeader } = load('@/components/site-header');
  return renderToStaticMarkup(React.createElement(SiteHeader, account === undefined ? {} : { account }));
}

// Visible controls (links and buttons) inside one <nav aria-label="..."> landmark.
function navControls(html, label) {
  const start = html.indexOf(`<nav aria-label="${label}"`);
  assert.notEqual(start, -1, `${label} nav is rendered`);
  const section = html.slice(start, html.indexOf('</nav>', start));
  return [...section.matchAll(/<(a|button)\b([^>]*)>([^<]*)<\/\1>/g)].map(([, tag, attrs, text]) => ({
    tag, text, href: attrs.match(/href="([^"]*)"/)?.[1], current: attrs.match(/aria-current="([^"]*)"/)?.[1],
  }));
}

const NAVS = ['Primary', 'Mobile primary'];
const PUBLIC = ['Home', 'Beaches', 'Photographers'];
const PAGES = ['/', '/beaches', '/beaches/dominical', '/app/footage', '/studio', '/settings/security'];
const SURFER_LINKS = [
  { href: '/app/footage', label: 'Your Footage' },
  { href: '/studio', label: 'Studio' },
  { href: '/settings/security', label: 'Account' },
];

for (const pathname of PAGES) {
  test(`guest on ${pathname}: both menus offer Sign in and no account links`, () => {
    for (const account of [undefined, null]) {
      const html = renderHeader(pathname, account);
      for (const nav of NAVS) {
        const controls = navControls(html, nav);
        assert.deepEqual(controls.map(c => c.text), [...PUBLIC, 'Sign in'], `${nav} on ${pathname}`);
        assert.equal(controls.at(-1).href, '/sign-in');
      }
      assert.doesNotMatch(html, /Sign out|Your Footage|>Studio<|>Account</);
    }
  });

  test(`signed in on ${pathname}: both menus show account links and Sign out, never Sign in`, () => {
    const html = renderHeader(pathname, { links: SURFER_LINKS, signOutAction: SIGN_OUT });
    for (const nav of NAVS) {
      const controls = navControls(html, nav);
      assert.deepEqual(controls.map(c => c.text), [...PUBLIC, 'Your Footage', 'Studio', 'Account', 'Sign out'], `${nav} on ${pathname}`);
      assert.deepEqual(controls.filter(c => c.tag === 'a').slice(3).map(c => c.href), ['/app/footage', '/studio', '/settings/security']);
      const signOut = controls.at(-1);
      assert.equal(signOut.tag, 'button');
      assert.ok(!controls.some(c => c.text === 'Sign in'), `${nav} on ${pathname} hides Sign in`);
      // Account links announce only their exact page as current.
      const accountCurrent = controls.filter(c => c.tag === 'a').slice(3).filter(c => c.current === 'page').map(c => c.href);
      assert.deepEqual(accountCurrent, SURFER_LINKS.some(l => l.href === pathname) ? [pathname] : [], `${nav} on ${pathname}`);
    }
    assert.equal((html.match(/<form\b/g) ?? []).length, 2, 'one sign-out form per menu');
    assert.match(html, /<button type="submit"[^>]*>Sign out<\/button>/);
  });
}

test('signed-in header switches its inline nav to the lg breakpoint; guest keeps md', () => {
  const guest = renderHeader('/', null);
  const member = renderHeader('/', { links: SURFER_LINKS, signOutAction: SIGN_OUT });
  assert.match(guest, /<nav aria-label="Primary" class="hidden items-center gap-1 md:flex"/);
  assert.match(member, /<nav aria-label="Primary" class="hidden items-center gap-1 lg:flex"/);
  assert.match(member, /class="[^"]*\blg:hidden\b[^"]*" aria-expanded="false" aria-controls="menu-id"/);
  assert.match(member, /id="menu-id" hidden="" class="[^"]*\blg:hidden\b/);
});

test('sign-out: the next render with no session restores Sign in and drops every account link', () => {
  const before = renderHeader('/studio', { links: SURFER_LINKS, signOutAction: SIGN_OUT });
  assert.match(before, /Sign out/);
  const after = renderHeader('/', null);
  for (const nav of NAVS) assert.deepEqual(navControls(after, nav).map(c => c.text), [...PUBLIC, 'Sign in']);
  assert.doesNotMatch(after, /Sign out|Your Footage|Studio|Moderation|settings\/security/);
});

// --- server side: per-request session -> links ---------------------------------

function fakeClient({ user = null, roles = [], rolesError = null, getUserThrows = false } = {}) {
  const calls = { from: [] };
  return {
    calls,
    client: {
      auth: { getUser: async () => { if (getUserThrows) throw new Error('synthetic network failure'); return { data: { user } }; } },
      from(table) {
        calls.from.push(table);
        return { select: () => ({ eq: async (_col, id) => ({ data: rolesError ? null : roles.map(role => ({ role, user_id: id })), error: rolesError }) }) };
      },
    },
  };
}

function loadAccountModule() {
  const rethrown = [];
  const load = makeLoader({
    'next/navigation': { unstable_rethrow: error => { if (error?.digest === 'NEXT_SYNTHETIC_SIGNAL') { rethrown.push(error); throw error; } } },
    '@/lib/supabase/server': { createClient: async () => { throw new Error('createClient must be injected in tests'); } },
  });
  return { mod: load('@/lib/auth/header-account'), rethrown };
}

const user = (id, extra = {}) => ({ id, is_anonymous: false, ...extra });

test('loadHeaderAccountLinks: guests and anonymous sessions get the guest header (null)', async () => {
  const { mod } = loadAccountModule();
  assert.equal(await mod.loadHeaderAccountLinks(async () => fakeClient().client), null);
  const anon = fakeClient({ user: user('00000000-0000-4000-8000-0000000000a1', { is_anonymous: true }), roles: ['surfer'] });
  assert.equal(await mod.loadHeaderAccountLinks(async () => anon.client), null);
  assert.deepEqual(anon.calls.from, [], 'anonymous session never reads roles');
});

test('loadHeaderAccountLinks: links follow the existing canAccessPath rules per role', async () => {
  const { mod } = loadAccountModule();
  const run = async roles => Array.from(await mod.loadHeaderAccountLinks(async () => fakeClient({ user: user('00000000-0000-4000-8000-0000000000b1'), roles }).client), l => l.label);
  assert.deepEqual(await run(['surfer']), ['Your Footage', 'Studio', 'Account']);
  assert.deepEqual(await run([]), ['Studio', 'Account'], 'role-less account: own-media Studio only');
  assert.deepEqual(await run(['photographer']), ['Studio', 'Account']);
  assert.deepEqual(await run(['moderator']), ['Your Footage', 'Studio', 'Moderation', 'Account']);
  const failed = await mod.loadHeaderAccountLinks(async () => fakeClient({ user: user('00000000-0000-4000-8000-0000000000b2'), roles: ['moderator'], rolesError: { message: 'synthetic' } }).client);
  assert.deepEqual(Array.from(failed, l => l.label), ['Studio', 'Account'], 'unreadable roles fail closed to signed-in-only links');
});

test('loadHeaderAccountLinks: consecutive sessions never inherit each other\'s links', async () => {
  const { mod } = loadAccountModule();
  const moderator = await mod.loadHeaderAccountLinks(async () => fakeClient({ user: user('00000000-0000-4000-8000-0000000000c1'), roles: ['moderator'] }).client);
  assert.ok(moderator.some(l => l.href === '/mod'));
  moderator.push({ href: '/mutated', label: 'Mutated' });
  const surfer = await mod.loadHeaderAccountLinks(async () => fakeClient({ user: user('00000000-0000-4000-8000-0000000000c2'), roles: ['surfer'] }).client);
  assert.deepEqual(Array.from(surfer, l => l.href), ['/app/footage', '/studio', '/settings/security']);
  assert.equal(await mod.loadHeaderAccountLinks(async () => fakeClient().client), null, 'signed out afterwards: guest again');
});

test('loadHeaderAccountLinks: unreadable session falls back to guest; framework signals are rethrown', async () => {
  const { mod, rethrown } = loadAccountModule();
  assert.equal(await mod.loadHeaderAccountLinks(async () => { throw new Error('NEXT_PUBLIC_SUPABASE_URL is not configured'); }), null);
  assert.equal(await mod.loadHeaderAccountLinks(async () => fakeClient({ getUserThrows: true }).client), null);
  const signal = Object.assign(new Error('synthetic dynamic signal'), { digest: 'NEXT_SYNTHETIC_SIGNAL' });
  await assert.rejects(mod.loadHeaderAccountLinks(async () => { throw signal; }), signal);
  assert.equal(rethrown.length, 1);
});

test('wiring: layout renders the session header in Suspense; nothing caches account state; sign-out revalidates the layout', () => {
  const layout = readFileSync('src/app/layout.tsx', 'utf8');
  assert.match(layout, /<Suspense fallback=\{[^}]*\}>\s*<SiteHeaderSession \/>\s*<\/Suspense>/);
  assert.doesNotMatch(layout, /<SiteHeader \/>/);
  const session = readFileSync('src/components/site-header-session.tsx', 'utf8');
  assert.match(session, /loadHeaderAccountLinks\(\)/);
  assert.match(session, /signOutAction/);
  for (const file of ['src/components/site-header-session.tsx', 'src/lib/auth/header-account.ts', 'src/components/site-header.tsx']) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /["']use cache|unstable_cache|cacheLife|cacheTag|\bcache\(/, `${file} must not cache per-account state`);
  }
  const actions = readFileSync('src/app/actions/auth.ts', 'utf8');
  const signOut = actions.slice(actions.indexOf('export async function signOutAction'));
  assert.match(signOut.slice(0, signOut.indexOf('\n}')), /auth\.signOut\(\);\s*revalidatePath\("\/", "layout"\);\s*redirect\("\/"\)/);
});
