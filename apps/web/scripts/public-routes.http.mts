/**
 * Optional HTTP smoke for important public routes.
 *
 *   PUBLIC_ROUTES_BASE_URL=http://127.0.0.1:3000 npm run test:public-routes
 *
 * Skips when PUBLIC_ROUTES_BASE_URL is unset so CI unit smoke stays offline-safe.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const base = process.env.PUBLIC_ROUTES_BASE_URL?.replace(/\/$/, "");

const PUBLIC_GET = [
  "/",
  "/beaches",
  "/beaches/rincon",
  "/photographers",
  "/privacy",
  "/rankings",
  "/rankings/surfhero",
  "/rankings/beachhero",
  "/sign-in",
] as const;

describe("HTTP public route smoke", { skip: !base }, () => {
  it("returns success HTML for core public pages", async () => {
    assert.ok(base);
    for (const pathname of PUBLIC_GET) {
      const res = await fetch(`${base}${pathname}`, {
        redirect: "manual",
        headers: { Accept: "text/html" },
      });
      assert.ok(
        res.status === 200 || res.status === 307 || res.status === 308,
        `${pathname} unexpected status ${res.status}`,
      );
      if (res.status === 200) {
        const contentType = res.headers.get("content-type") ?? "";
        assert.match(
          contentType,
          /text\/html/i,
          `${pathname} should return HTML, got ${contentType}`,
        );
      }
    }
  });

  it("does not expose private app shells to anonymous users as 200 HTML", async () => {
    assert.ok(base);
    for (const pathname of ["/app", "/studio", "/mod"] as const) {
      const res = await fetch(`${base}${pathname}`, {
        redirect: "manual",
        headers: { Accept: "text/html" },
      });
      assert.ok(
        res.status === 302 || res.status === 303 || res.status === 307,
        `${pathname} should redirect anonymous users, got ${res.status}`,
      );
    }
  });
});
