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
  "/studio",
  "/studio/upload",
  "/studio/drops",
  "/studio/claims",
  "/mod",
  "/mod/reports",
  "/mod/disputes",
] as const;

const SETTINGS_ROUTES = ["/settings", "/settings/security"] as const;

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

    for (const pathname of NESTED_ROUTES.filter((p) =>
      p.startsWith("/studio"),
    )) {
      const decision = redirectOf(pathname, true, ["surfer"]);
      assert.deepEqual(decision, {
        type: "redirect",
        pathname: "/onboarding/role",
        search: { error: "wrong-role" },
      });
      assert.equal(canAccessPath(pathname, ["surfer"]), false);
    }

    const modDenied = redirectOf("/mod", true, ["surfer", "photographer"]);
    assert.deepEqual(modDenied, {
      type: "redirect",
      pathname: "/onboarding/role",
      search: { error: "wrong-role" },
    });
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

    assert.deepEqual(redirectOf("/mod", true, ["moderator"]), {
      type: "allow",
    });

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

  it("protects shared Settings without imposing a role requirement", () => {
    const signedInRoleSets: AppRole[][] = [
      [],
      ["surfer"],
      ["photographer"],
      ["moderator"],
      ["surfer", "photographer"],
      ["surfer", "photographer", "moderator"],
    ];

    for (const pathname of SETTINGS_ROUTES) {
      assert.deepEqual(redirectOf(pathname, false, []), {
        type: "redirect",
        pathname: "/sign-in",
        search: { next: pathname },
      });

      for (const roles of signedInRoleSets) {
        assert.deepEqual(redirectOf(pathname, true, roles), { type: "allow" });
      }
    }
  });

  it("applies the studio role matrix to Studio settings", () => {
    assert.deepEqual(redirectOf("/studio/settings", false, []), {
      type: "redirect",
      pathname: "/sign-in",
      search: { next: "/studio/settings" },
    });
    assert.deepEqual(redirectOf("/studio/settings", true, []), {
      type: "redirect",
      pathname: "/onboarding/role",
    });
    assert.deepEqual(redirectOf("/studio/settings", true, ["surfer"]), {
      type: "redirect",
      pathname: "/onboarding/role",
      search: { error: "wrong-role" },
    });

    for (const roles of [
      ["photographer"],
      ["moderator"],
      ["surfer", "photographer"],
      ["surfer", "moderator"],
      ["photographer", "moderator"],
      ["surfer", "photographer", "moderator"],
    ] satisfies AppRole[][]) {
      assert.deepEqual(redirectOf("/studio/settings", true, roles), {
        type: "allow",
      });
    }
  });
});
