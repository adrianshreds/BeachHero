import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as runtime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

const root = new URL("../src/", import.meta.url);
function load(path) {
  const exports = {};
  const source = readFileSync(new URL(path, root), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  vm.runInNewContext(compiled, { exports, require(name) {
    if (name === "react/jsx-runtime") return runtime;
    if (name === "@/components/page-header") return load("components/page-header.tsx");
    throw new Error("Forbidden dependency/read/write: " + name);
  }, fetch() { throw new Error("Forbidden fetch"); } });
  return exports;
}
const actions = {
  "sessions": ["createSurfSessionAction", "updateSurfSessionAction", "deleteSurfSessionDraftAction", "confirmSurfSessionAction", "linkDiscoveryRequestAction"],
  "moderation-sessions": ["reviewSurfSessionEligibilityAction"],
};
for (const [file, names] of Object.entries(actions)) {
  for (const name of names) test(name + " refuses stale invocation without input/auth/database access", async () => {
    const action = load("app/actions/" + file + ".ts")[name];
    const hostile = new Proxy({}, { get() { throw new Error("Retired action inspected input"); } });
    const result = await action(hostile, hostile);
    assert.equal(result.ok, false);
    assert.match(result.message, /not available in this MVP/);
    assert.equal(result.redirectTo, undefined);
    assert.equal(result.sessionId, undefined);
  });
}
for (const route of ["app/sessions", "app/sessions/new", "app/sessions/[id]", "mod/sessions", "mod/sessions/[id]", "rankings/surfhero", "rankings"]) {
  test(route + " renders unavailable without private history or ranking reads", async () => {
    const hostile = new Proxy({}, { get() { throw new Error("Retired page inspected query"); } });
    const html = renderToStaticMarkup(await load("app/" + route + "/page.tsx").default(hostile));
    assert.match(html, /not available in this MVP/);
    assert.doesNotMatch(html, /<form|<input|<table|href=.*sessions|href=.*surfhero/);
  });
}
