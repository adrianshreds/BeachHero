import "server-only";
import { cookies } from "next/headers";
import { appOrigin } from "../auth-links";
import { betterAccount, prepareEmailSignIn, withActiveMailbox } from "./account";
import { betterAuthRuntime, requiredEnv } from "./config";
import {
  CODE_TTL_SECONDS, issueCodeCookie, magicLinkIdentifier, readCodeCookie, RESEND_COOLDOWN_SECONDS,
} from "./sign-in-code-core";
import type { CodeStore } from "./sign-in-code-store";
import { issueSettingsProof } from "./settings-proof";

export type CodeKind = "sign-in" | "settings";

// Two code cookies, each with the narrowest path that still reaches the page asking: the sign-in page's server
// actions never see the emailed link's own cookie (path /auth/callback), and nothing here widens that one.
const COOKIES: Record<CodeKind, { name: string; path: string }> = {
  "sign-in": { name: "bh-code", path: "/login" },
  settings: { name: "bh-code-settings", path: "/settings" },
};

export function codeStore(): CodeStore {
  return { pool: betterAuthRuntime().pool, secret: requiredEnv("BETTER_AUTH_SECRET") };
}

export async function readCode(kind: CodeKind) {
  return readCodeCookie(requiredEnv("BETTER_AUTH_SECRET"), (await cookies()).get(COOKIES[kind].name)?.value);
}

/** Whether this browser asked for a code a moment ago, and how long it still has to wait to ask again. */
export async function codeProgress(kind: CodeKind) {
  const cookie = await readCode(kind);
  const waitSeconds = cookie ? Math.max(0, RESEND_COOLDOWN_SECONDS - (Math.floor(Date.now() / 1000) - cookie.issuedSec)) : 0;
  return { awaiting: cookie !== null, waitSeconds };
}

const cookieOptions = (kind: CodeKind) => ({
  httpOnly: true, secure: appOrigin().startsWith("https:"), sameSite: "lax" as const, path: COOKIES[kind].path,
});

/** Sets the code cookie (a fresh time, the same browser key when asking again) and returns its key. */
export async function writeCode(kind: CodeKind, reuseKey?: string) {
  const issued = issueCodeCookie(requiredEnv("BETTER_AUTH_SECRET"), Math.floor(Date.now() / 1000), reuseKey);
  (await cookies()).set(COOKIES[kind].name, issued.value, { ...cookieOptions(kind), maxAge: CODE_TTL_SECONDS });
  return issued.cookieKey;
}

export async function clearCode(kind: CodeKind) {
  (await cookies()).set(COOKIES[kind].name, "", { ...cookieOptions(kind), maxAge: 0 });
}

/** The Set-Cookie lines that end both code cookies, for a response that finishes a sign-in. */
export function clearedCodeCookies() {
  const secure = appOrigin().startsWith("https:");
  return (Object.keys(COOKIES) as CodeKind[]).map((kind) =>
    `${COOKIES[kind].name}=; Max-Age=0; Path=${COOKIES[kind].path}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`);
}

export type Redeemed = { userId: string; sessionCookies: string[]; settingsGrant: string };

/**
 * The one way a sign-in link or a typed code becomes a session. The caller has already used up the code row (so
 * it works once) and passes what the row held. Everything that can refuse refuses here, the same for both:
 *  - the token must belong to the sealed address, and the mailbox must be active (not being deleted);
 *  - there are no native accounts to link: only a ready account signs in;
 *  - for settings (`subject` set): the person who signs in must be that subject AND must be the one signed in
 *    right now in this browser, so a second tab or another account cannot switch the session.
 * A refusal after the session was created deletes the session, and the grant for settings is issued here too:
 * proving the mailbox by email counts as the settings re-verification, so one code does both.
 */
export async function redeemSignIn(input: {
  token: string; email: string; subject?: string; headers: Headers;
}): Promise<Redeemed | null> {
  const { auth, pool } = betterAuthRuntime();
  const outcome = await withActiveMailbox(input.email, async () => {
    if (input.subject) {
      const current = await auth.api.getSession({ headers: input.headers, query: { disableCookieCache: true } });
      if (current?.user.id !== input.subject || !await betterAccount(input.subject)) return null;
    }
    const verified = await auth.api.magicLinkVerify({ query: { token: input.token }, headers: input.headers, asResponse: true });
    if (!verified.ok) return null;
    const result = await verified.json();
    if (typeof result.token !== "string") return null;
    const refuse = async () => {
      await pool.query("delete from session where token = $1", [result.token]);
      return null;
    };
    if (!result.user?.emailVerified || result.user.email !== input.email || (input.subject && result.user.id !== input.subject)) {
      return refuse();
    }
    const state = input.subject ? "ready" : await prepareEmailSignIn(result.user.id);
    if (state === "blocked" || state === "prove") return refuse();
    return {
      userId: String(result.user.id), sessionCookies: verified.headers.getSetCookie(),
      settingsGrant: await issueSettingsProof(result.user.id, result.token),
    };
  });
  if (!outcome) {
    await pool.query("delete from verification where identifier = $1", [magicLinkIdentifier(input.token)]);
    return null;
  }
  return { userId: outcome.userId, sessionCookies: outcome.sessionCookies, settingsGrant: outcome.settingsGrant };
}
