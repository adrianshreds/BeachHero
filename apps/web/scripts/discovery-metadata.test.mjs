import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const require = createRequire(import.meta.url);
// Real installed Next serializers; this is output validation, not an HTTP test.
const { resolveRobots, resolveSitemap } = require("next/dist/build/webpack/loaders/metadata/resolve-route-data.js");
// Synthetic configuration only: never resolved or contacted.
const origin = "https://discovery-fixture.org";

function load(relative, configuredOrigin) {
  const filename = path.join(root, relative);
  const source = readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    fileName: filename,
  }).outputText;
  const loaded = { exports: {} };
  // Framework/UI stubs isolate exported metadata; no Auth, network, or font fetch.
  const localRequire = (id) => {
    if (id === "@/lib/public-site") return load("lib/public-site.ts", configuredOrigin);
    if (id === "next/font/google") return { Geist: () => ({}), Geist_Mono: () => ({}) };
    if (id.startsWith("@/components/") || id.endsWith(".css")) return {};
    // /beaches page dependencies: only module-level metadata is read, render is never called.
    if (id === "next/navigation") return { redirect: () => {} };
    if (id === "@/data/beaches" || id === "@/lib/media/public-search") return {};
    if (id === "react" || id === "react/jsx-runtime") return require(id);
    throw new Error(`Unexpected dependency: ${id}`);
  };
  vm.runInNewContext(compiled, {
    module: loaded, exports: loaded.exports, require: localRequire, URL,
    process: { env: configuredOrigin === undefined ? {} : { NEXT_PUBLIC_SITE_URL: configuredOrigin } },
  }, { filename });
  return loaded.exports;
}

// JSON round-trip only removes VM realm prototypes, not production behavior.
const plain = (value) => JSON.parse(JSON.stringify(value));

test("root metadata describes manual capture and anonymous owner-published discovery", () => {
  const { metadata } = load("app/layout.tsx");
  assert.doesNotMatch(metadata.description, /surf logging|sessions|scoring/i);
  assert.match(metadata.description, /beach and date/i);
  assert.match(metadata.description, /manually/i);
  assert.match(metadata.description, /without an account/i);
  assert.match(metadata.description, /owners.*publish/i);
  assert.equal(metadata.title.default, "BeachHero");
  assert.equal(metadata.icons.icon[0].url, "/brand/beachhero-b.png");
  assert.equal(metadata.icons.apple[0].url, "/brand/beachhero-b.png");
});

test("beaches directory metadata describes public photo discovery by beach and capture date", () => {
  const { metadata } = load("app/beaches/page.tsx");
  assert.equal(metadata.title, "Beaches");
  assert.equal(metadata.description,
    "Browse supported surf spots and find public surf photos by beach and capture date.");
  assert.doesNotMatch(metadata.description, /sample|directory of/i);
  assert.deepEqual(Object.keys(metadata).sort(), ["description", "title"]);
});

const invalid = [undefined, "", "garbage", "http://discovery-fixture.org", "//discovery-fixture.org",
  "https://user:pass@discovery-fixture.org", "https://discovery-fixture.org/path",
  "https://discovery-fixture.org/../", "https://discovery-fixture.org?query=1",
  "https://discovery-fixture.org?", "https://discovery-fixture.org#fragment",
  "https://discovery-fixture.org#", "https://localhost", "https://app.localhost",
  "https://127.0.0.1", "https://2130706433", "https://[::1]", "https://192.168.1.1",
  "https://10.0.0.1", "https://169.254.169.254", "https://intranet", "https://app.local",
  "https://example.com", "https://www.example.org", "https://app.test",
  "https://dev.discovery-fixture.org", "https://staging.discovery-fixture.org",
  "https://discovery-fixture.org:3000", " https://discovery-fixture.org", "https://discovery-fixture.org\\evil"];

test("absent or invalid public origin fails closed in helper, metadata and both routes", () => {
  for (const value of invalid) {
    const helper = load("lib/public-site.ts", value);
    assert.equal(helper.getPublicSiteOrigin(), null, String(value));
    assert.equal(helper.getPublicSiteOrigin(value), null, String(value));
    assert.deepEqual(plain(load("app/robots.ts", value).default()), {
      rules: { userAgent: "*", disallow: "/" },
    });
    assert.deepEqual(plain(load("app/sitemap.ts", value).default()), []);
    const { metadata } = load("app/layout.tsx", value);
    assert.deepEqual(plain(metadata.robots), { index: false, follow: false });
    assert.equal(metadata.metadataBase, undefined);
    assert.equal(metadata.alternates, undefined);
  }
});

test("explicit HTTPS origin permits only the homepage, excluding samples and private URLs", () => {
  for (const value of [origin, `${origin}/`, "https://DISCOVERY-FIXTURE.org"]) {
    const helper = load("lib/public-site.ts", value);
    assert.equal(helper.getPublicSiteOrigin(), origin);
    assert.equal(helper.getPublicSiteOrigin(value), origin);
    const robots = plain(load("app/robots.ts", value).default());
    assert.deepEqual(robots, {
      rules: { userAgent: "*", allow: "/$", disallow: "/" },
      sitemap: `${origin}/sitemap.xml`,
    });
    const entries = plain(load("app/sitemap.ts", value).default());
    assert.deepEqual(entries, [{ url: `${origin}/` }]);
    for (const excluded of ["/sign-in", "/auth/callback", "/studio", "/app/footage/private-id",
      "/settings/security", "/account", "/mod", "/api/media/private-id/content", "/invite/token",
      "/onboarding", "/beaches", "/beaches/sample", "/beaches/sample/media/id", "/rankings"]) {
      assert.ok(!entries.some(({ url }) => new URL(url).pathname === excluded));
      assert.ok(excluded.startsWith(robots.rules.disallow));
      assert.notEqual(excluded, robots.rules.allow.slice(0, -1));
    }
    const { metadata } = load("app/layout.tsx", value);
    assert.equal(metadata.metadataBase.origin, origin);
    assert.deepEqual(plain(metadata.robots), { index: true, follow: true });
    // No root canonical inherited by unrelated pages.
    assert.equal(metadata.alternates, undefined);
  }
});

test("Next serializes the exported routes without fallback hosts or extra URLs", () => {
  assert.equal(resolveRobots(load("app/robots.ts").default()), "User-Agent: *\nDisallow: /\n\n");
  const emptyXml = resolveSitemap(load("app/sitemap.ts").default());
  assert.ok(!emptyXml.includes("<loc>"));
  assert.equal(resolveRobots(load("app/robots.ts", origin).default()),
    `User-Agent: *\nAllow: /$\nDisallow: /\n\nSitemap: ${origin}/sitemap.xml\n`);
  const publicXml = resolveSitemap(load("app/sitemap.ts", origin).default());
  assert.ok(publicXml.includes(`<loc>${origin}/</loc>`));
  assert.equal(publicXml.split("<loc>").length - 1, 1);
});
