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

// Better Auth's session cookie, under both names it can have (the second on an https origin).
const SESSION_COOKIES = ["bh-lifecycle.session_token", "__Secure-bh-lifecycle.session_token"];

/**
 * Ends a provisional session: one Better Auth has just made but that must not be used. Its Next.js hook queued the
 * session cookie on this response the moment the session was made; that cookie is expired here first, which needs
 * no database, so the browser never receives a usable one even if deleting the row then fails. With no provisional
 * session (a refusal before one was made) nothing is touched, so a session the browser already had is kept.
 */
export async function discardSession(token: string | undefined, provisional = token !== undefined) {
  if (!provisional) return;
  try {
    const store = await cookies();
    for (const name of SESSION_COOKIES) {
      store.set(name, "", { path: "/", maxAge: 0, httpOnly: true, sameSite: "lax", secure: name.startsWith("__Secure-") });
    }
  } catch {
    // Outside a request there is no response to send a cookie with.
  }
  if (token) await betterAuthRuntime().pool.query("delete from session where token = $1", [token]).catch(() => undefined);
}

export type Redeemed = { userId: string; sessionCookies: string[]; settingsGrant: string };
/**
 * "busy": a passing fault (the mailbox lock stayed busy past its timeout, or its connection could not be made)
 * stopped the sign-in BEFORE the credential was used, so the same code or button can be tried again. "refused":
 * the credential is spent or not accepted, as before.
 */
export type Redemption = ({ status: "ok" } & Redeemed) | { status: "refused" } | { status: "busy" };

/**
 * The one way a sign-in link or a typed code becomes a session. The caller has matched the code or button to this
 * browser's live row and passes what the row held, with `spend`, which uses it up. `spend` runs only once the mailbox
 * lock is held, so it works once (one caller deletes the row) and a fault before that leaves it usable. Everything
 * that can refuse refuses here, the same for both:
 *  - the token must belong to the sealed address, and the mailbox must be active (not being deleted);
 *  - there are no native accounts to link: only a ready account signs in;
 *  - for settings (`subject` set): the person who signs in must be that subject AND must be the one signed in
 *    right now in this browser, so a second tab or another account cannot switch the session.
 * A refusal after the session was created deletes the session, and the grant for settings is issued here too:
 * proving the mailbox by email counts as the settings re-verification, so one code does both.
 */
export async function redeemSignIn(input: {
  token: string; email: string; subject?: string; headers: Headers; spend: () => Promise<boolean>;
}): Promise<Redemption> {
  const { auth, pool } = betterAuthRuntime();
  // Whether Better Auth has made a session (and queued its cookie) yet, and its token once known. A refusal before
  // that (a link for someone other than the signed-in person) leaves the browser's own session alone.
  let provisional = false;
  let made: string | undefined;
  let used = false;
  let outcome: Redeemed | "spent" | null;
  try {
    outcome = await withActiveMailbox(input.email, async () => {
      // Spent here, inside the lock: a second submission of the same code or button waits for the lock and then
      // finds the row gone.
      if (!await input.spend()) return "spent" as const;
      used = true;
      if (input.subject) {
        const current = await auth.api.getSession({ headers: input.headers, query: { disableCookieCache: true } });
        if (current?.user.id !== input.subject || !await betterAccount(input.subject)) return null;
      }
      const verified = await auth.api.magicLinkVerify({ query: { token: input.token }, headers: input.headers, asResponse: true });
      if (!verified.ok) return null;
      provisional = true;
      const result = await verified.json();
      if (typeof result.token !== "string") return null;
      made = result.token;
      if (!result.user?.emailVerified || result.user.email !== input.email || (input.subject && result.user.id !== input.subject)) {
        return null;
      }
      const state = input.subject ? "ready" : await prepareEmailSignIn(result.user.id);
      if (state === "blocked" || state === "prove") return null;
      return {
        userId: String(result.user.id), sessionCookies: verified.headers.getSetCookie(),
        settingsGrant: await issueSettingsProof(result.user.id, result.token),
      };
    });
  } catch (error) {
    // A fault after the session was made (an account check, the settings proof) must not leave it usable.
    await discardSession(made, provisional);
    if (!used) {
      // Nothing was spent: the person may try the same code or button again. The operator sees a category only.
      console.error("[auth] sign-in kept for a retry: temporary failure before the code was used");
      return { status: "busy" };
    }
    throw error;
  }
  // Another submission of the same code or button got there first; it made the session (or was refused) itself.
  if (outcome === "spent") return { status: "refused" };
  if (!outcome) {
    // A mailbox that is being deleted is refused for good: its code and button are spent, as any refusal spends them.
    if (!used) await input.spend().catch(() => false);
    await discardSession(made, provisional);
    await pool.query("delete from verification where identifier = $1", [magicLinkIdentifier(input.token)]);
    return { status: "refused" };
  }
  return { status: "ok", userId: outcome.userId, sessionCookies: outcome.sessionCookies, settingsGrant: outcome.settingsGrant };
}
