import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { safeRedirectPath } from "../src/lib/auth/safe-redirect.ts";

const origin = "https://beachhero.example";

describe("safeRedirectPath", () => {
  it("allows relative app paths", () => {
    assert.equal(
      safeRedirectPath("/settings/security", origin),
      "/settings/security",
    );
    assert.equal(
      safeRedirectPath("/app/footage?tab=new", origin),
      "/app/footage?tab=new",
    );
  });

  it("rejects open-redirect tricks", () => {
    assert.equal(safeRedirectPath("@evil.tld", origin), null);
    assert.equal(safeRedirectPath("/@evil.tld", origin), null);
    assert.equal(safeRedirectPath("//evil.tld", origin), null);
    assert.equal(safeRedirectPath("/\\evil.tld", origin), null);
    assert.equal(safeRedirectPath("https://evil.tld", origin), null);
    assert.equal(safeRedirectPath("https://evil.tld/phish", origin), null);
    assert.equal(safeRedirectPath("\\\\evil.tld", origin), null);
    assert.equal(safeRedirectPath("/%2F%2Fevil.tld", origin), null);
  });
});
