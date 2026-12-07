import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import type { Page } from "playwright";
import type { Inbox } from "./plain-inbox.mts";

export const NOTICE = /^Check your email for a sign-in link\./;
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
      return { id: String(index), link, subject, text, html };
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
