// Exercises the actual homepage smoke callback with read-only, in-memory source
// mutations. No production files are changed and no other smoke cases execute.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const smoke = ts.createSourceFile('smoke.mts', readFileSync(path.join(root, 'scripts/smoke.mts'), 'utf8'), ts.ScriptTarget.Latest, true);
const callbacks = [];
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(smoke) === 'it' &&
      node.arguments[0]?.text === 'keeps homepage copy accurate for the web MVP') {
    callbacks.push(node.arguments[1]);
  }
  ts.forEachChild(node, visit);
}
visit(smoke);
assert.equal(callbacks.length, 1, 'exercise exactly the existing homepage smoke case');
const code = ts.transpileModule(`(${callbacks[0].getText(smoke)})();`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function check(overrides = {}) {
  vm.runInNewContext(code, {
    assert, path, root, existsSync, createRequire,
    readFileSync(file, encoding) {
      const relative = path.relative(root, String(file));
      return Object.hasOwn(overrides, relative) ? overrides[relative] : readFileSync(file, encoding);
    },
  }, { filename: 'homepage-smoke-callback.js' });
}
const pagePath = 'src/app/page.tsx';
const componentPath = 'src/components/marketing-home.tsx';
const page = readFileSync(path.join(root, pagePath), 'utf8');
const component = readFileSync(path.join(root, componentPath), 'utf8');
function replace(source, before, after) {
  assert.ok(source.includes(before), `mutation target missing: ${before}`);
  return source.replace(before, after);
}
function rejects(overrides, message) {
  assert.throws(() => check(overrides), (error) => error.code === 'ERR_ASSERTION' && message.test(error.message));
}

test('active homepage import/render composition passes the actual smoke witness', () => check());
test('disconnected MarketingHome cannot supply browsing copy through an unused import', () => {
  rejects({ [pagePath]: replace(page, '<MarketingHome sampleBeaches={getActiveBeaches().slice(0, 3)} />', '<main>Welcome</main>') }, /home must promote published media browsing/);
});
test('unrendered browsing copy cannot satisfy the homepage requirement', () => {
  // The sample beach cards also render legitimate browsing copy. Remove those
  // from this counterexample so only the now-unrendered step literals remain.
  rejects({
    [pagePath]: replace(page, '<MarketingHome sampleBeaches={getActiveBeaches().slice(0, 3)} />', '<MarketingHome sampleBeaches={[]} />'),
    [componentPath]: replace(component, '{step.body}', '{null}'),
  }, /home must promote published media browsing/);
});
test('missing public browse CTA fails even when browsing copy remains', () => {
  rejects({ [componentPath]: component.replaceAll('href="/beaches"', 'href="/photographers"') }, /home must link to public beach browsing/);
});
for (const promise of ['earn SurfHero hours with opt-in native tracking', 'Opt into beach geofencing', 'Automatic GPS tracking', 'Earn SurfHero hours']) {
  test(`active retired promise fails: ${promise}`, () => {
    rejects({ [componentPath]: replace(component, '<main>', `<main><p>${promise}</p>`) }, /home must not/);
  });
}
test('page-level retired promise fails while MarketingHome remains active', () => {
  rejects({ [pagePath]: replace(page, 'return <MarketingHome sampleBeaches={getActiveBeaches().slice(0, 3)} />;', 'return <><p>Opt into beach geofencing</p><MarketingHome sampleBeaches={getActiveBeaches().slice(0, 3)} /></>;') }, /home must not/);
});
