// What the sign-in callback logs when it refuses a link, and which message the login page shows for each reason.
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkRefusalLine, refusalError, userAgentFamily, type LinkRefusal } from "../src/lib/better-auth/link-diagnostics.ts";

const AGENTS = {
  "ios-inapp": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  "ios-safari": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  "ios-chrome": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/125.0.6422.80 Mobile/15E148 Safari/604.1",
  "android-webview": "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.0.0 Mobile Safari/537.36",
  chrome: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 Edg/125.0.2535.51",
  firefox: "Mozilla/5.0 (X11; Linux x86_64; rv:126.0) Gecko/20100101 Firefox/126.0",
  safari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  other: "curl/8.7.1",
} as const;

test("the user-agent header is reduced to one short family", () => {
  for (const [family, agent] of Object.entries(AGENTS)) assert.equal(userAgentFamily(agent), family, family);
  assert.equal(userAgentFamily(null), "none");
  assert.equal(userAgentFamily(""), "none");
});

test("the log line carries a reason and a family, never the user agent text, a token, an address or an IP", () => {
  const hostile = `${AGENTS["ios-inapp"]} token=SECRET123 someone@example.test 203.0.113.9\n[auth] forged line`;
  const line = linkRefusalLine("no-cookie", hostile);
  assert.equal(line, "[auth] sign-in link refused: no-cookie ua=ios-inapp");
  assert.equal(/SECRET123|example\.test|203\.0\.113|forged|\n/.test(line), false);
  assert.equal(linkRefusalLine("bad-token", "x".repeat(100_000)).length < 80, true, "a huge header cannot make a huge line");
});

test("only the browser checks, which need no database, say 'open it in the same browser'", () => {
  const reasons: Record<LinkRefusal, "browser" | "link"> = {
    "no-cookie": "browser", "bad-browser-proof": "browser",
    "bad-token": "link", "bad-settings-proof": "link", "bad-intent": "link", "not-accepted": "link",
  };
  for (const [reason, error] of Object.entries(reasons)) assert.equal(refusalError(reason as LinkRefusal), error, reason);
});
