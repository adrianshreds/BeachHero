import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function source(relativePath: string): string {
  return readFileSync(path.join(root, relativePath), "utf8");
}

describe("Settings hubs source contract", () => {
  it("keeps the shared hub role-neutral and server-session protected", () => {
    const page = source("src/app/settings/page.tsx");

    assert.match(page, /supabase\.auth\.getUser\(\)/);
    assert.match(page, /redirect\("\/sign-in\?next=\/settings"\)/);
    assert.match(page, /href="\/settings\/security"/);
    assert.doesNotMatch(page, /requireRolesOrRedirect|fetchUserRoles/);
  });

  it("keeps studio settings behind the photographer or moderator guard", () => {
    const page = source("src/app/studio/settings/page.tsx");

    assert.match(
      page,
      /requireRolesOrRedirect\(\["photographer", "moderator"\]/,
    );
    assert.match(page, /nextPath: "\/studio\/settings"/);
    assert.match(page, /href="\/settings"/);
  });

  it("links the security screen back to the shared hub", () => {
    const page = source("src/app/settings/security/page.tsx");

    assert.match(page, /href="\/settings"/);
    assert.match(page, /Back to Settings/);
  });
});
