import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import type { Page } from "playwright";
import { pinnedFetch } from "../../src/lib/loopback-policy.ts";
import { localUrl } from "./browser-harness.mts";

export const NOTICE = /^Check your email for a sign-in link\./;
export const PROXY_HEADERS = { "x-forwarded-host": "0.0.0.0:3000", "x-forwarded-proto": "http" };

export async function mailLink(mailUrl: string, appUrl: string, email: string, previous?: string, native = false) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const search = new URL("/api/v1/search", mailUrl);
    search.searchParams.set("query", `to:${email}`);
    const results = await pinnedFetch(mailUrl)(search);
    assert.equal(results.status, 200, "Mailpit search failed");
    const { messages } = await results.json() as { messages: { ID: string }[] };
    const message = messages[0];
    if (message && message.ID !== previous) {
      const detail = await pinnedFetch(mailUrl)(new URL(`/api/v1/message/${message.ID}`, mailUrl));
      assert.equal(detail.status, 200, "Mailpit lookup failed");
      const { Subject, Text, HTML } = await detail.json() as { Subject: string; Text: string; HTML: string };
      const href = (native
        ? Text.match(/https?:\/\/\S+\/auth\/v1\/verify\?\S+/)
        : Text.match(/https?:\/\/\S+\/auth\/callback\?\S+/))?.[0];
      if (!href) throw new Error("No clickable authentication link");
      const anchor = HTML.match(/href="([^"]+)"/)?.[1];
      if (!anchor || anchor.replaceAll("&amp;", "&") !== href) throw new Error("Missing clickable email button");
      const link = new URL(href);
      if (link.origin !== appUrl) throw new Error("Email link has an unexpected origin");
      if (native) {
        const redirect = new URL(link.searchParams.get("redirect_to") ?? "");
        assert.equal(redirect.origin, localUrl("APP_URL"));
        assert.equal(redirect.pathname, "/auth/link-existing/callback");
      }
      return { id: message.ID, link, subject: Subject, text: Text, html: HTML };
    }
    await setTimeout(250);
  }
  throw new Error("The local inbox did not receive the expected message");
}

export async function requestLink(page: Page, email: string) {
  const form = page.getByRole("form", { name: "Sign in with an email link" });
  await form.getByLabel("Email", { exact: true }).fill(email);
  await form.getByRole("button", { name: "Send sign-in link" }).tap();
  const notice = form.getByRole("status").filter({ hasText: NOTICE });
  await notice.waitFor();
  return notice.textContent();
}

export async function redeem(page: Page, link: URL, destination: string) {
  const callback = "**/auth/callback?token=*";
  await page.route(callback, (route) => route.continue({ headers: { ...route.request().headers(), ...PROXY_HEADERS } }));
  const response = page.waitForResponse((res) => new URL(res.url()).pathname === "/auth/callback");
  try {
    await page.goto(link.href);
    assert.equal((await response).headers().location, destination);
  } catch {
    const actual = await response.then((res) => res.headers().location, () => undefined);
    const path = actual ? new URL(actual, "http://127.0.0.1").pathname : "no redirect";
    throw new Error(`Email callback did not reach the expected route (got ${path})`);
  } finally {
    await page.unroute(callback);
  }
}
