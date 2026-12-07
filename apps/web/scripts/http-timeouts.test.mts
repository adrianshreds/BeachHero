// The preload that lets a slow upload run past Node's 300 s request timeout (scripts/http-timeouts.cjs).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const preload = fileURLToPath(new URL("./http-timeouts.cjs", import.meta.url));

function servers(env: Record<string, string> = {}) {
  const program = `
    const http = require("node:http"); const https = require("node:https");
    const plain = http.createServer(() => {}); const bare = http.createServer();
    const tls = https.createServer({}, () => {});
    const own = http.createServer({ requestTimeout: 90000 }, () => {});
    console.log(JSON.stringify([plain, bare, tls, own].map((s) => [s.requestTimeout, s.headersTimeout, s.connectionsCheckingInterval])));`;
  const run = spawnSync(process.execPath, ["--require", preload, "-e", program], {
    encoding: "utf8", env: { PATH: process.env.PATH, ...env },
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as number[][];
}

test("every server gets a request timeout that outlasts the 30-minute upload deadline", () => {
  const [plain, bare, tls, own] = servers();
  for (const server of [plain, bare, tls]) assert.deepEqual(server, [1_920_000, 60_000, 30_000]);
  assert.equal(1_920_000 > 30 * 60_000, true, "longer than the longest allowed upload");
  assert.equal(own[0], 90_000, "a caller's own option still wins");
});

test("an operator can change the timeout, but not below a minute", () => {
  assert.equal(servers({ BEACHHERO_REQUEST_TIMEOUT_SECONDS: "3600" })[0][0], 3_600_000);
  assert.equal(servers({ BEACHHERO_REQUEST_TIMEOUT_SECONDS: "5" })[0][0], 1_920_000, "a too small value is ignored");
  assert.equal(servers({ BEACHHERO_REQUEST_TIMEOUT_SECONDS: "abc" })[0][0], 1_920_000);
});

test("the test switch allows a short timeout so a suite can prove the preload is active", () => {
  const [server] = servers({ BEACHHERO_HTTP_TIMEOUT_TEST: "1", BEACHHERO_REQUEST_TIMEOUT_SECONDS: "2", BEACHHERO_TIMEOUT_CHECK_SECONDS: "1" });
  assert.deepEqual(server, [2_000, 2_000, 1_000]);
});
