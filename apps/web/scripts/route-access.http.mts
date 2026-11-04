/**
 * Optional HTTP checks against a running Next.js server.
 *
 *   ROUTE_ACCESS_BASE_URL=http://127.0.0.1:3000 npm run test:route-access
 *
 * Without ROUTE_ACCESS_BASE_URL the suite skips (CI smoke still covers the
 * pure access matrix in route-access.test.mts).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const base = process.env.ROUTE_ACCESS_BASE_URL?.replace(/\/$/, "");

const NESTED = [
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
  "/mod/disputes",
] as const;

describe("HTTP anonymous route access", { skip: !base }, () => {
  it("redirects anonymous browsers from every gated nested route to sign-in", async () => {
    assert.ok(base);
    for (const pathname of NESTED) {
      const res = await fetch(`${base}${pathname}`, {
        redirect: "manual",
        headers: { Accept: "text/html" },
      });
      assert.ok(
        res.status === 307 || res.status === 302 || res.status === 303,
        `${pathname} expected redirect, got ${res.status}`,
      );
      const location = res.headers.get("location") ?? "";
      const redirected = new URL(location, base);
      assert.equal(
        redirected.pathname,
        "/sign-in",
        `${pathname} should redirect to /sign-in, got ${location}`,
      );
      assert.equal(
        redirected.searchParams.get("next"),
        pathname,
        `${pathname} should preserve next=, got ${location}`,
      );
    }
  });
});
