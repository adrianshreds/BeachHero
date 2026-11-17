// HERO-47: retired rankings loading and loaded states, rendered from source.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as runtime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

const root = new URL("../src/", import.meta.url);
const allowed = {
  "@/components/page-header": "components/page-header.tsx",
  "@/components/state-panel": "components/state-panel.tsx",
};
function load(path) {
  const exports = {};
  const source = readFileSync(new URL(path, root), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  vm.runInNewContext(compiled, { exports, require(name) {
    if (name === "react/jsx-runtime") return runtime;
    if (name === "next") return {};
    if (allowed[name]) return load(allowed[name]);
    throw new Error("Forbidden dependency/read/write: " + name);
  }, fetch() { throw new Error("Forbidden fetch"); } });
  return exports;
}
const text = (html) => html.replace(/<[^>]+>/g, " ");
const promise = /rank|score|point|hour|session|leaderboard|SurfHero|board/i;
const action = /<a\b|<form|<button|<input|<select|<table|href=/i;

test("delayed rankings route promises neither scores nor tracked hours", () => {
  const html = renderToStaticMarkup(load("app/rankings/loading.tsx").default());
  assert.match(html, /role="status"/);
  assert.match(html, /aria-busy="true"/);
  assert.match(text(html), /Loading/);
  assert.doesNotMatch(text(html), promise);
  assert.doesNotMatch(html, action);
});

for (const route of ["rankings", "rankings/surfhero", "rankings/beachhero"]) {
  test(route + " loaded page explains retirement and offers no ranking or session action", async () => {
    const hostile = new Proxy({}, { get() { throw new Error("Retired page inspected props"); } });
    const html = renderToStaticMarkup(await load("app/" + route + "/page.tsx").default(hostile));
    assert.match(html, /<h1[^>]*>[^<]*unavailable<\/h1>/);
    assert.match(text(html), /not available in this MVP|has been retired/);
    assert.doesNotMatch(html, action);
  });
}
