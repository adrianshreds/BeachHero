import assert from "node:assert/strict";
import { test } from "node:test";
import { createOriginFetch, fixtureDatabaseUrl, loopbackOrigin, pinnedFetch, resolveOnOrigin } from "./lib/integration-url-policy.mts";

const app = "http://127.0.0.1:38386";

test("lifecycle configuration accepts only HTTP loopback origins", () => {
  assert.equal(loopbackOrigin(`${app}/`, "APP_URL"), app);
  assert.equal(loopbackOrigin("http://localhost:59321", "BEACHHERO_FIXTURE_URL"), "http://localhost:59321");
  assert.equal(loopbackOrigin("http://[::1]:59321", "BEACHHERO_FIXTURE_URL"), "http://[::1]:59321");

  for (const value of [
    "",
    "//localhost:59321",
    "https://localhost:59321",
    "http://127.example.invalid:59321",
    "http://example.invalid:59321",
    "http://192.0.2.1:59321",
    "http://[::]:59321",
    "http://sample:fixture@localhost:59321",
    "http://localhost:59321/path",
    "http://localhost:59321/?query",
    "http://localhost:59321/#section",
  ]) {
    assert.throws(() => loopbackOrigin(value, "APP_URL"), /^Error: APP_URL must be an HTTP loopback origin$/);
  }
});

test("relative pagination and absolute retry destinations stay on the exact app origin", () => {
  const page = new URL("/mod?before=cursor", app);
  assert.equal(resolveOnOrigin(app, "?before=older#queue", page).href, `${app}/mod?before=older#queue`);
  assert.equal(resolveOnOrigin(app, `${app}/mod?mod=revoked`, page).href, `${app}/mod?mod=revoked`);

  for (const reference of [
    "//example.invalid/mod",
    "//127.0.0.1:59321/mod",
    "http://localhost:38386/mod",
    "https://127.0.0.1:38386/mod",
    "http://sample@127.0.0.1:38386/mod",
    "blob:http://127.0.0.1:38386/mod",
  ]) {
    assert.throws(() => resolveOnOrigin(app, reference, page), /must stay on its configured HTTP origin/);
  }
});

test("fixture SQL requires a loopback beachhero database without connection overrides", () => {
  const local = "postgresql://postgres:fixture@127.0.0.1:62322/beachhero";
  assert.equal(fixtureDatabaseUrl(local).hostname, "127.0.0.1");
  assert.equal(fixtureDatabaseUrl("postgres://postgres:fixture@[::1]:62322/beachhero").hostname, "[::1]");
  for (const value of [
    "",
    local.replace("127.0.0.1", "127.example.invalid"),
    local.replace("127.0.0.1", "192.0.2.1"),
    local.replace(":62322", ""),
    local.replace(/\/beachhero$/, "/other"),
    `${local}?host=example.invalid`,
    `${local}?service=other`,
  ]) {
    assert.throws(() => fixtureDatabaseUrl(value), /must point to the loopback beachhero database of a disposable PostgreSQL/);
  }
});

test("requests force manual redirects and refuse off-origin destinations before transport", async () => {
  const calls: { url: string; method?: string; redirect?: RequestRedirect }[] = [];
  const request = createOriginFetch(app, async (input, init) => {
    calls.push({ url: String(input), method: init?.method, redirect: init?.redirect });
    return new Response(null, { status: 303, headers: { location: "http://example.invalid/mod" } });
  });

  const response = await request("/mod", { method: "POST", redirect: "follow" });
  assert.equal(response.status, 303);
  const location = response.headers.get("location");
  assert.ok(location);
  assert.throws(() => request(location), /must stay on its configured HTTP origin/);
  assert.throws(() => request(new Request("http://127.0.0.1:59321/mod")), /must stay on its configured HTTP origin/);
  assert.deepEqual(calls, [{ url: `${app}/mod`, method: "POST", redirect: "manual" }]);
});

test("credentialed requests pass only same-origin destinations with redirects disabled", async () => {
  const calls: RequestRedirect[] = [];
  const request = pinnedFetch(app, async (_input, options) => {
    assert.equal(options?.cache, "no-store");
    if (options?.redirect) calls.push(options.redirect);
    return new Response(null, { status: 200 });
  });

  await request(new Request(`${app}/api`), { redirect: "follow" });
  assert.throws(() => request("http://127.0.0.1:59321/api"), /must stay on its configured HTTP origin/);
  assert.deepEqual(calls, ["error"]);
});
