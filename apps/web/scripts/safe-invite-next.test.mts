import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  INVITE_CLEAR_ALLOWED_NEXT,
  safeInviteClearDestination,
  safeInviteClearPath,
} from "../src/lib/referrals/safe-invite-next.ts";

describe("invite clear next allowlist", () => {
  it("accepts exact onboarding destinations and rejects open-redirect tricks", () => {
    for (const path of INVITE_CLEAR_ALLOWED_NEXT) {
      assert.equal(safeInviteClearPath(path), path);
    }

    assert.equal(safeInviteClearPath(null), "/onboarding/find-footage");
    assert.equal(safeInviteClearPath("/app"), "/onboarding/find-footage");
    assert.equal(safeInviteClearPath("//evil.example"), "/onboarding/find-footage");
    assert.equal(
      safeInviteClearPath("/\\evil.example"),
      "/onboarding/find-footage",
    );
    assert.equal(
      safeInviteClearPath("/%5cevil.example"),
      "/onboarding/find-footage",
    );
    assert.equal(
      safeInviteClearPath("https://evil.example/phish"),
      "/onboarding/find-footage",
    );

    const origin = "http://127.0.0.1:3000";
    const valid = safeInviteClearDestination(
      "/onboarding/find-footage/beach",
      origin,
    );
    assert.equal(valid.origin, new URL(origin).origin);
    assert.equal(valid.pathname, "/onboarding/find-footage/beach");

    for (const malicious of [
      "/\\evil.example",
      "//evil.example",
      "/%5cevil.example",
      "https://evil.example/",
      "/onboarding/find-footage/../..//evil.example",
    ]) {
      const dest = safeInviteClearDestination(malicious, origin);
      assert.equal(dest.origin, new URL(origin).origin, malicious);
      assert.equal(dest.pathname, "/onboarding/find-footage", malicious);
    }
  });
});
