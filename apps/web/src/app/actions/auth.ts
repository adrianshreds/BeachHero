"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { appOrigin, AUTH_RETURN_COOKIE, authReturnPath } from "@/lib/auth-links";
import { signUpPasswordError } from "@/lib/password-strength";
import type { MessageKey } from "@/lib/i18n/messages";
import { getLocale } from "@/lib/i18n/server";
import { betterAuthRuntime, proofSignature, replacePassword, settingsGrantSeconds } from "@/lib/better-auth/config";
import { logMailFailure, mayReceive } from "@/lib/better-auth/mail";
import { parseSetCookieHeader, toCookieOptions } from "better-auth/cookies";
import { LINK_BINDING_SECONDS, RESEND_COOLDOWN_SECONDS, normalizeCode, withinResendPause } from "@/lib/better-auth/sign-in-code-core";
import { forgetCode, liveEmail, liveFor, matchCode } from "@/lib/better-auth/sign-in-code-store";
import { clearCode, codeStore, discardSession, readCode, redeemSignIn, writeCode, type CodeKind } from "@/lib/better-auth/sign-in-code";
import { authSession, currentAccount } from "@/lib/better-auth/viewer";
import { betterAccount, withActiveMailbox } from "@/lib/better-auth/account";
import { takeAuthBudget } from "@/lib/better-auth/throttle";
import { SETTINGS_PROOF_COOKIE, checkSettingsProof } from "@/lib/better-auth/settings-proof";

// `at` marks each answer (so the same error twice is announced twice); `sent` is true when a new code was asked
// for (whether or not one could be sent: the page says the same either way), false during the resend pause.
export type AuthState = {
  error?: MessageKey; info?: MessageKey; step?: "code"; waitSeconds?: number; at?: number; next?: string; sent?: boolean;
};
const CODE_NOTICE = "codeNotice" as const;
const PASSWORD_ERROR = "passwordError" as const;

function emailAddress(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

/**
 * Asks for a code (and its link) for one address. The page answers the same way for every address: one that is
 * unknown, not approved, being deleted or over its limits looks exactly like one that got a code, and the pause
 * before asking again comes from the browser's own cookie, never from whether a code exists.
 */
async function sendCode(kind: CodeKind, email: string | null, next: string, settingsSubject?: string): Promise<AuthState> {
  const { auth, mailConfig } = betterAuthRuntime();
  const now = Math.floor(Date.now() / 1000);
  const previous = await readCode(kind);
  if (previous && withinResendPause(previous.issuedSec, now)) {
    return { step: "code", info: CODE_NOTICE, waitSeconds: RESEND_COOLDOWN_SECONDS - (now - previous.issuedSec), at: Date.now(), next, sent: false };
  }
  const cookieKey = await writeCode(kind, previous?.cookieKey);
  const state: AuthState = { step: "code", info: CODE_NOTICE, waitSeconds: RESEND_COOLDOWN_SECONDS, at: Date.now(), next, sent: true };
  // The emailed button's browser binding: an opaque value derived from this browser's code key alone (no address;
  // the callback takes the address from the sealed code row). Every request that gets past the pause sets the same
  // cookies here, before anything about the address or a live code is known, so the response headers are the same
  // whether or not a code exists, is sent, is refused or fails; and because the value only depends on the key, a
  // resend sets the value it already had and cannot break the button in an email already received.
  const browser = proofSignature("link-intent", cookieKey);
  const store = await cookies();
  // These two outlive the code (LINK_BINDING_SECONDS): a button pressed late in this same browser then reaches the
  // code check and is told the code expired, with its destination kept, instead of being told it is the wrong
  // browser. They grant nothing once the code is gone: the link still needs this browser's live code row.
  // The return cookie is only where a refused button sends the person back to: a button that is accepted goes to
  // the destination sealed with its own code (below, `next` in the metadata), so this cookie, shared by every tab
  // of the browser and set again by a later request whose email may fail, never decides where an email leads.
  const cookieOptions = { httpOnly: true, secure: appOrigin().startsWith("https:"),
    sameSite: "lax" as const, path: "/auth/callback", maxAge: LINK_BINDING_SECONDS };
  store.set("bh-link-intent", browser, cookieOptions);
  store.set(AUTH_RETURN_COOKIE, next, cookieOptions);
  // A resend with no live code behind it (none was ever stored, or it was used up) has no address to go to.
  if (!email) return state;
  const locale = await getLocale();
  try {
    // A resend to the address this browser already holds a live code for has its own small allowance.
    const resend = previous ? await liveFor(codeStore(), previous.cookieKey, email, settingsSubject ?? "sign-in") : false;
    // The allowance is spent first, and an address that is not approved gets
    // the same notice and no email, so the page shows nothing about the list.
    if (await takeAuthBudget("mail", email, { resend })) {
      if (!mayReceive(mailConfig, email)) {
        logMailFailure("not-allowed");
        return state;
      }
      await withActiveMailbox(email, async () => {
        await auth.api.signInMagicLink({
          headers: await headers(),
          body: { email, metadata: { browser, settingsSubject, locale, cookieKey, next } },
        });
      });
    }
  } catch {
    // Account, delivery, and rate-limit state are private.
  }
  return state;
}

export async function emailCodeAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const email = emailAddress(formData);
  if (!email) return { error: "emailInvalid", at: Date.now() };
  // "Forgot your password" is the same code, and it lands on Settings, where the new password is set.
  return sendCode("sign-in", email, formData.get("forgot") ? "/settings" : authReturnPath(formData.get("next")));
}

/**
 * "Send a new code" on the sign-in page. The address is the one sealed in this browser's live code, so it works
 * after a reload (when the page no longer knows what was typed) and cannot be changed on the way. Without a live
 * code (used up by wrong tries, or never stored because the address was refused) the address the page still
 * holds is used if there is one; otherwise the answer is the same neutral one and nothing is sent.
 */
export async function resendCodeAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const cookie = await readCode("sign-in");
  const sealed = cookie ? await liveEmail(codeStore(), cookie.cookieKey, "sign-in").catch(() => null) : null;
  return sendCode("sign-in", sealed ?? emailAddress(formData), authReturnPath(formData.get("next")));
}

/**
 * Types a code on the page that asked for it. Every way to fail says the same thing. The one other answer, "try
 * again in a moment", comes only after the right code for this browser's live row, when a passing fault stopped
 * the sign-in before the code was used: the code still works, and a right code never counts as a miss.
 */
async function checkCode(kind: CodeKind, formData: FormData, subject?: string): Promise<AuthState | "ok"> {
  const failed: AuthState = { step: "code", error: "codeWrong", at: Date.now() };
  const code = normalizeCode(formData.get("code"));
  const cookie = await readCode(kind);
  // Something that cannot be a code (wrong length or characters) is not a try: it never reaches the code row.
  if (!code || !cookie) return failed;
  const taken = await matchCode(codeStore(), cookie.cookieKey, code, subject ?? "sign-in");
  if (taken.status !== "ok") return failed;
  const redeemed = await redeemSignIn({ token: taken.token, email: taken.email, subject, headers: await headers(), spend: taken.spend });
  // A right code is never counted as a try (see matchCode), so this answer leaves every miss the person had.
  if (redeemed.status === "busy") return { step: "code", error: "signInBusy", at: Date.now() };
  if (redeemed.status !== "ok") return failed;

  const store = await cookies();
  for (const [name, parsed] of parseSetCookieHeader(redeemed.sessionCookies.join(", "))) {
    if (name) store.set(name, parsed.value, toCookieOptions(parsed));
  }
  store.set(SETTINGS_PROOF_COOKIE, redeemed.settingsGrant, {
    httpOnly: true, secure: appOrigin().startsWith("https:"), sameSite: "lax", path: "/", maxAge: settingsGrantSeconds,
  });
  await clearCode(kind);
  store.set("bh-link-intent", "", { path: "/auth/callback", maxAge: 0 });
  store.set(AUTH_RETURN_COOKIE, "", { path: "/auth/callback", maxAge: 0 });
  return "ok";
}

export async function verifyCodeAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const outcome = await checkCode("sign-in", formData);
  if (outcome !== "ok") return outcome;
  redirect(authReturnPath(formData.get("next")));
}

/** Goes back to asking for an address: the waiting code is dropped with the cookie that points at it. */
export async function differentEmailAction(): Promise<void> {
  const cookie = await readCode("sign-in");
  if (cookie) await forgetCode(codeStore(), cookie.cookieKey).catch(() => undefined);
  await clearCode("sign-in");
}

export async function passwordSignInAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const email = emailAddress(formData);
  const password = String(formData.get("password") ?? "");
  const failed: AuthState = { error: PASSWORD_ERROR, at: Date.now() };
  if (!email || !password || password.length > 128) return failed;
  const { auth } = betterAuthRuntime();

  // Better Auth's Next.js hook queues the session cookie the moment the password is accepted, before BeachHero has
  // checked the account behind it. Unless that check passes, the session is ended (its cookie expired in this same
  // response, then its row deleted), whether the check said no or failed.
  let made: string | undefined;
  let accepted = false;
  try {
    if (!await takeAuthBudget("password", email)) return failed;
    await withActiveMailbox(email, async () => {
      const result = await auth.api.signInEmail({ headers: await headers(), body: { email, password } });
      made = result.token;
      accepted = !!await betterAccount(result.user.id);
    });
  } catch {
    accepted = false;
  } finally {
    if (!accepted && made) await discardSession(made);
  }
  if (!accepted) return failed;
  redirect(authReturnPath(formData.get("next")));
}

export async function sendSettingsCodeAction(): Promise<AuthState> {
  const session = await authSession();
  if (!session?.user.emailVerified || !await currentAccount()) redirect("/login?next=%2Fsettings");
  return sendCode("settings", session.user.email, "/settings", session.user.id);
}

export async function verifySettingsCodeAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const session = await authSession();
  if (!session?.user.emailVerified || !await currentAccount()) redirect("/login?next=%2Fsettings");
  const outcome = await checkCode("settings", formData, session.user.id);
  if (outcome !== "ok") return outcome;
  redirect("/settings?email=confirmed");
}

export async function setPasswordAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const session = await authSession();
  if (!session?.user.emailVerified || !await currentAccount()) redirect("/login?next=%2Fsettings");

  const password = String(formData.get("password") ?? "");
  const passwordError = signUpPasswordError(password, session.user.email);
  if (passwordError) return { error: passwordError, at: Date.now() };
  if (password !== formData.get("confirm")) return { error: "passwordMismatch", at: Date.now() };
  if (!await checkSettingsProof(session.user.id, session.session.token, true)) {
    // The confirmation ran out: drop its cookie so the page turns back into "Email me a code".
    (await cookies()).delete(SETTINGS_PROOF_COOKIE);
    return { error: "verifyBeforeSaving", at: Date.now() };
  }

  (await cookies()).delete(SETTINGS_PROOF_COOKIE);
  const { auth } = betterAuthRuntime();
  let replaced = false;
  try {
    const accounts = await auth.api.listUserAccounts({ headers: await headers() });
    replaced = accounts.some((account) => account.providerId === "credential");
    const saved = await withActiveMailbox(session.user.email, async () => {
      if (replaced) await replacePassword(session.user.email, password);
      else await auth.api.setPassword({ body: { newPassword: password }, headers: await headers() });
      return true;
    });
    if (!saved) throw new Error("Account is unavailable");
  } catch {
    return { error: "passwordSaveFailed", at: Date.now() };
  }

  if (replaced) redirect("/login?next=%2Fsettings");
  redirect("/settings?password=enabled");
}
