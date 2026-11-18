import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { test } from "node:test";

// Every page.tsx sets a tab title (metadata / generateMetadata) and renders one h1.
// Source-level check; mutually exclusive return branches are listed below.

const webRoot = resolve(import.meta.dirname, "..");
const appRoot = join(webRoot, "src", "app");

// Shared components that render the page's single h1 themselves.
const H1_PROVIDERS = ["<PageHeader", "<MarketingHome", 'titleAs="h1"'];

// Pages whose return branches are exclusive; each branch renders exactly one h1.
const BRANCHED_H1: Record<string, number> = {
  "beaches/[slug]/media/[id]/page.tsx": 2, // unavailable StatePanel h1 vs viewer h1
};

const KNOWN_MISSING = new Set<string>([
  // studio

  // mod
  "mod/reports/page.tsx",
  "mod/reports/[id]/page.tsx",
  "mod/sessions/page.tsx",
  "mod/sessions/[id]/page.tsx",

  // public, rankings, settings
  "page.tsx",
  "rankings/page.tsx",
  "rankings/surfhero/page.tsx",
  "settings/security/page.tsx",

  // sign-in and onboarding
  "sign-in/page.tsx",
  "sign-in/verify/page.tsx",
  "onboarding/role/page.tsx",
  "onboarding/find-footage/page.tsx",
  "onboarding/find-footage/beach/page.tsx",
  "onboarding/find-footage/when/page.tsx",
  "onboarding/find-footage/confirm/page.tsx",
  "onboarding/find-footage/results/page.tsx",
]);

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return pages(path);
    return name === "page.tsx" ? [relative(appRoot, path).split(sep).join("/")] : [];
  });
}

function countH1(source: string): number {
  const literal = source.match(/<h1\b/g)?.length ?? 0;
  return H1_PROVIDERS.reduce((sum, marker) => sum + source.split(marker).length - 1, literal);
}

/** Retired stubs that only call notFound() never render a page of their own. */
function rendersNothing(source: string): boolean {
  return /\bnotFound\(\);/.test(source) && !/\breturn\b/.test(source);
}

const all = pages(appRoot).sort();

for (const page of all) {
  test(`${page} has a title and one h1`, () => {
    const source = readFileSync(join(appRoot, page), "utf8");
    if (rendersNothing(source)) return;
    const hasMetadata = /export (const metadata\b|(async )?function generateMetadata\b)/.test(source);
    const h1 = countH1(source);
    const ok = hasMetadata && h1 === (BRANCHED_H1[page] ?? 1);
    if (KNOWN_MISSING.has(page)) {
      assert.ok(!ok, `${page} is fixed: delete it from KNOWN_MISSING`);
      return;
    }
    assert.ok(hasMetadata, `${page} exports metadata or generateMetadata`);
    assert.equal(h1, BRANCHED_H1[page] ?? 1, `${page} renders exactly one h1`);
  });
}

test("KNOWN_MISSING only names real pages", () => {
  for (const page of KNOWN_MISSING) assert.ok(all.includes(page), `${page} exists`);
});
