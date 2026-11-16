import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'next.config.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const exports = {};
vm.runInNewContext(outputText, { exports, process: { cwd: () => root } });
const config = exports.default;

test('Webpack compiles global Tailwind through the existing loader before built-in CSS handling', () => {
  assert.equal(typeof config.webpack, 'function', 'Webpack currently never runs the installed Tailwind compiler');
  const cssModules = Object.freeze({ test: /\.module\.css$/, use: ['existing-scoped-css-loader'] });
  const input = { module: { rules: [cssModules] } };
  const result = config.webpack(input, { dev: true });
  assert.equal(result, input);
  assert.equal(result.module.rules[0], cssModules, 'preserve existing built-in CSS modules');
  const added = result.module.rules.slice(1);
  assert.equal(added.length, 1);
  const rule = added[0];
  assert.equal(rule.enforce, 'pre', 'Tailwind must run before Next resolves CSS imports');
  assert.ok(rule.test.test(path.join(root, 'src/app/globals.css')));
  assert.ok(rule.test.test('C:\\project\\apps\\web\\src\\app\\globals.css'));
  for (const other of ['src/components/card.module.css', 'src/components/theme.css', 'test.css', 'globals.css']) {
    assert.equal(rule.test.test(path.join(root, other)), false, `do not replace unrelated CSS handling: ${other}`);
  }
  assert.equal(rule.use.length, 1);
  assert.equal(rule.use[0].loader, '@tailwindcss/turbopack', 'reuse the already installed real compiler; no new adapter/dependency');
  assert.equal(rule.use[0].options.base, root, 'scan only this app root');
  assert.equal(typeof require(rule.use[0].loader), 'function');
  assert.equal(config.turbopack.rules['*.css'].loaders[0], '@tailwindcss/turbopack', 'preserve existing default bundler');
});
