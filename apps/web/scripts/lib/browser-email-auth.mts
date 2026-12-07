import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import type { Page } from "playwright";
import type { Inbox } from "./plain-inbox.mts";

export const NOTICE = /^We sent a code to your email\./;
export const CODE_PATTERN = /^[A-HJKMNP-Z2-9]{8}$/m;
export const PROXY_HEADERS = { "x-forwarded-host": "0.0.0.0:3000", "x-forwarded-proto": "http" };

/**
 * The newest sign-in email to `email` in the local inbox, after `previous` (the id an earlier call returned),
 * with the clickable link checked in both the text and the HTML button.
 */
export async function mailLink(inbox: Inbox, appUrl: string, email: string, previous?: string) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const all = inbox.to(email);
    const index = all.length - 1;
    if (index >= 0 && String(index) !== previous) {
      const { subject, text, html } = all[index];
      const href = text.match(/https?:\/\/\S+\/auth\/callback\?\S+/)?.[0];
      if (!href) throw new Error("No clickable authentication link");
      const anchor = html.match(/href="([^"]+)"/)?.[1];
      if (!anchor || anchor.replaceAll("&amp;", "&") !== href) throw new Error("Missing clickable email button");
      const link = new URL(href);
      if (link.origin !== appUrl) throw new Error("Email link has an unexpected origin");
      const code = text.match(CODE_PATTERN)?.[0];
      if (!code || !html.includes(code)) throw new Error("The email carries no verification code in both versions");
      return { id: String(index), link, subject, text, html, code };
    }
    await setTimeout(250);
  }
  throw new Error("The local inbox did not receive the expected message");
}

/**
 * Asks for a code on the sign-in page and waits for the code step. The browser's resend pause (30 seconds) would
 * make a second request from the same browser send nothing, so the pause cookie is dropped first: the same as
 * waiting it out. The pause itself is tested on its own (sign-in-code.browser.mts).
 */
export async function requestLink(page: Page, email: string) {
  await page.context().clearCookies({ name: "bh-code" });
  // A page still showing the code step goes back to asking for an address, as a person would.
  const different = page.getByRole("button", { name: "Use a different email" });
  if (await different.isVisible()) await different.tap();
  const form = page.getByRole("form", { name: "Sign in with an email code" });
  await form.getByLabel("Email", { exact: true }).fill(email);
  await form.getByRole("button", { name: "Continue with email" }).tap();
  await page.getByRole("heading", { name: "Check your email" }).waitFor();
  const notice = page.locator("#code-notice");
  await notice.waitFor();
  return notice.textContent();
}

/** Types the code from the email into the page that asked for it. */
export async function typeCode(page: Page, code: string, destination: string | RegExp) {
  const form = page.getByRole("form", { name: "Check your email" });
  await form.getByLabel("Login code").fill(code);
  await form.getByRole("button", { name: "Sign in", exact: true }).tap();
  await page.waitForURL((url) => typeof destination === "string" ? url.pathname + url.search === destination : destination.test(url.pathname + url.search));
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
