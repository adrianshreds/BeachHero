import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  getAllBeaches,
  getBeachBySlug,
  getBeachSlugs,
} from "../src/data/beaches.ts";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("beach sample data", () => {
  it("exposes unique slugs and stable ids", () => {
    const beaches = getAllBeaches();
    assert.ok(beaches.length >= 3, "expected a usable sample directory");

    const slugs = beaches.map((beach) => beach.slug);
    const ids = beaches.map((beach) => beach.id);
    assert.equal(new Set(slugs).size, slugs.length);
    assert.equal(new Set(ids).size, ids.length);

    for (const beach of beaches) {
      assert.ok(beach.name.trim().length > 0);
      assert.ok(beach.summary.trim().length > 0);
      assert.match(beach.slug, /^[a-z0-9-]+$/);
      assert.ok(!("visits" in beach));
      assert.ok(!("attendees" in beach));
    }
  });

  it("resolves beaches by slug", () => {
    for (const slug of getBeachSlugs()) {
      const beach = getBeachBySlug(slug);
      assert.ok(beach);
      assert.equal(beach.slug, slug);
    }
    assert.equal(getBeachBySlug("not-a-real-beach"), undefined);
  });
});

describe("public routes exist", () => {
  it("keeps homepage, directory, detail, and photographer entry files", () => {
    const required = [
      "src/app/page.tsx",
      "src/app/beaches/page.tsx",
      "src/app/beaches/[slug]/page.tsx",
      "src/app/beaches/[slug]/not-found.tsx",
      "src/app/photographers/page.tsx",
      "src/app/not-found.tsx",
      "src/components/site-header.tsx",
    ];

    for (const relative of required) {
      assert.ok(
        existsSync(path.join(root, relative)),
        `missing route/component file: ${relative}`,
      );
    }
  });
});

describe("HERO-6 auth routes exist", () => {
  it("keeps email-code sign-in, onboarding, and role-neutral security settings", () => {
    const required = [
      "src/app/sign-in/page.tsx",
      "src/app/sign-in/verify/page.tsx",
      "src/app/onboarding/role/page.tsx",
      "src/app/onboarding/find-footage/page.tsx",
      "src/app/settings/security/page.tsx",
      "src/app/app/page.tsx",
      "src/app/studio/page.tsx",
      "src/middleware.ts",
      "src/app/actions/auth.ts",
      "src/lib/auth/password.ts",
      "src/lib/auth/roles.ts",
    ];

    for (const relative of required) {
      assert.ok(
        existsSync(path.join(root, relative)),
        `missing auth file: ${relative}`,
      );
    }
  });
});
