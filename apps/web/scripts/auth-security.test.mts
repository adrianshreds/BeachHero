import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PASSWORD_MIN_LENGTH,
  passwordsMatch,
  userHasPasswordEnabled,
  validatePassword,
} from "../src/lib/auth/password.ts";
import {
  canAccessPath,
  homePathForRoles,
  isAppRole,
} from "../src/lib/auth/roles.ts";

describe("password helpers", () => {
  it("rejects short or letter-only passwords", () => {
    assert.equal(validatePassword("short").ok, false);
    assert.equal(validatePassword("abcdefgh").ok, false);
    assert.equal(validatePassword("abc12345").ok, true);
    assert.ok(PASSWORD_MIN_LENGTH >= 8);
  });

  it("requires confirmation match", () => {
    assert.equal(passwordsMatch("abc12345", "abc12345").ok, true);
    assert.equal(passwordsMatch("abc12345", "other").ok, false);
  });

  it("detects password_enabled metadata only", () => {
    assert.equal(userHasPasswordEnabled({ user_metadata: {} }), false);
    assert.equal(
      userHasPasswordEnabled({ user_metadata: { password_enabled: true } }),
      true,
    );
  });
});

describe("role routing guards", () => {
  it("maps roles to homes and blocks cross-role paths", () => {
    assert.equal(homePathForRoles(["surfer"]), "/app");
    assert.equal(homePathForRoles(["photographer"]), "/studio");
    assert.equal(homePathForRoles([]), "/onboarding/role");
    assert.equal(canAccessPath("/app", ["surfer"]), true);
    assert.equal(canAccessPath("/studio", ["surfer"]), false);
    assert.equal(canAccessPath("/mod", ["photographer"]), false);
    assert.equal(canAccessPath("/mod", ["moderator"]), true);
    assert.equal(isAppRole("surfer"), true);
    assert.equal(isAppRole("admin"), false);
  });

  it("applies the same role rules to nested private routes", () => {
    assert.equal(canAccessPath("/app/footage", ["surfer"]), true);
    assert.equal(canAccessPath("/app/sessions/new", ["photographer"]), false);
    assert.equal(canAccessPath("/studio/upload", ["photographer"]), true);
    assert.equal(canAccessPath("/studio/drops", ["surfer"]), false);
    assert.equal(canAccessPath("/mod", ["moderator"]), true);
  });
});

