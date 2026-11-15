import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canAccessPath,
  resolveProtectedAccess,
  type AppRole,
} from "../src/lib/auth/roles.ts";


const NESTED_ROUTES = [
  "/app",
  "/app/sessions",
  "/app/sessions/new",
  "/app/footage",
  "/app/claims",
  "/app/claims/11111111-1111-4111-8111-111111111111",
  "/studio",
  "/studio/upload",
  "/studio/drops",
  "/studio/claims",
  "/studio/claims/11111111-1111-4111-8111-111111111111",
  "/mod",
  "/mod/reports",
  "/mod/disputes",
  "/mod/disputes/11111111-1111-4111-8111-111111111111",
] as const;

function redirectOf(
  pathname: string,
  hasUser: boolean,
  roles: AppRole[],
) {
  return resolveProtectedAccess({ pathname, hasUser, roles });
}

describe("protected nested route access matrix", () => {
  it("sends anonymous requests for every gated route to sign-in with next=", () => {
    for (const pathname of NESTED_ROUTES) {
      const decision = redirectOf(pathname, false, []);
      assert.deepEqual(decision, {
        type: "redirect",
        pathname: "/sign-in",
        search: { next: pathname },
      });
    }
  });

  it("blocks wrong-role sessions on nested /app, /studio, and /mod routes", () => {
    for (const pathname of NESTED_ROUTES.filter((p) => p.startsWith("/app"))) {
      const decision = redirectOf(pathname, true, ["photographer"]);
      assert.deepEqual(decision, {
        type: "redirect",
        pathname: "/onboarding/role",
        search: { error: "wrong-role" },
      });
      assert.equal(canAccessPath(pathname, ["photographer"]), false);
    }

    // HERO-45: own-media /studio routes are open to any signed-in account.
    for (const pathname of NESTED_ROUTES.filter((p) =>
      p.startsWith("/studio"),
    )) {
      assert.deepEqual(redirectOf(pathname, true, ["surfer"]), { type: "allow" });
      assert.deepEqual(redirectOf(pathname, true, []), { type: "allow" });
      assert.equal(canAccessPath(pathname, ["surfer"]), true);
    }

    for (const pathname of NESTED_ROUTES.filter((p) => p.startsWith("/mod"))) {
      assert.deepEqual(redirectOf(pathname, true, ["surfer", "photographer"]), {
        type: "redirect",
        pathname: "/onboarding/role",
        search: { error: "wrong-role" },
      });
      assert.equal(canAccessPath(pathname, ["surfer", "photographer"]), false);
    }
  });

  it("allows authorized roles on nested routes and sends role-less users to onboarding", () => {
    for (const pathname of NESTED_ROUTES.filter((p) => p.startsWith("/app"))) {
      assert.deepEqual(redirectOf(pathname, true, ["surfer"]), {
        type: "allow",
      });
      assert.deepEqual(redirectOf(pathname, true, ["moderator"]), {
        type: "allow",
      });
    }

    for (const pathname of NESTED_ROUTES.filter((p) =>
      p.startsWith("/studio"),
    )) {
      assert.deepEqual(redirectOf(pathname, true, ["photographer"]), {
        type: "allow",
      });
      assert.deepEqual(redirectOf(pathname, true, ["moderator"]), {
        type: "allow",
      });
    }

    for (const pathname of NESTED_ROUTES.filter((p) => p.startsWith("/mod"))) {
      assert.deepEqual(redirectOf(pathname, true, ["moderator"]), { type: "allow" });
    }

    assert.deepEqual(redirectOf("/app/footage", true, []), {
      type: "redirect",
      pathname: "/onboarding/role",
    });
  });

  it("leaves public and non-role-gated protected paths alone once signed in", () => {
    assert.deepEqual(
      redirectOf("/beaches", false, []),
      { type: "allow" },
    );
    assert.deepEqual(
      redirectOf("/settings/security", true, ["surfer"]),
      { type: "allow" },
    );
    assert.deepEqual(
      redirectOf("/onboarding/role", true, []),
      { type: "allow" },
    );
  });
});
