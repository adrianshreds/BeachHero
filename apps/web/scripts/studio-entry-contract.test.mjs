import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import { test } from "node:test";
import ts from "typescript";
import { renderToStaticMarkup } from "react-dom/server";

// Existing offline VM/transpile pattern: real page, PageHeader and React SSR.
// Only Next Link is replaced with an anchor. Auth/data imports are rejected:
// this verifies role-independent entry rendering, not backend access or guards.
const require = createRequire(import.meta.url);
function load(relative) {
  const filename = new URL(`../src/${relative}`, import.meta.url);
  const mod = { exports: {} };
  const code = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    },
  }).outputText;
  vm.runInNewContext(code, {
    module: mod, exports: mod.exports,
    require(name) {
      if (name === "next/link") return { __esModule: true, default: "a" };
      if (name === "react/jsx-runtime") return require(name);
      if (name === "@/components/page-header") return load("components/page-header.tsx");
      if (name === "@/components/ui-links") return load("components/ui-links.ts");
      throw new Error(`Unexpected dependency (no Auth/data permitted): ${name}`);
    },
  }, { filename: filename.pathname });
  return mod.exports;
}

test("Studio renders ordinary-account publication guidance and browse/upload/manage links without role lookup", async () => {
  const html = renderToStaticMarkup(await load("app/studio/page.tsx").default());
  assert.doesNotMatch(html, /always requires moderation|Photographer|Switch to surfer home/);
  assert.match(html, /One account lets you browse, upload and manage your own media/);
  assert.match(html, /beach and beach-local capture date manually; exact time is optional/);
  assert.match(html, /New uploads stay private until you explicitly publish them/);
  assert.match(html, /href="\/beaches"[^>]*>Browse public media by beach and date — no sign-in required<\/a>/);
  for (const href of ["/studio/upload", "/studio/upload/bulk", "/studio/media", "/studio/drops", "/settings/security"]) {
    assert.ok(html.includes(`href="${href}"`), `Retained destination: ${href}`);
  }
});
