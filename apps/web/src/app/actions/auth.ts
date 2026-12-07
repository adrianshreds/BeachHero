"use server";

import { randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { appOrigin, AUTH_RETURN_COOKIE, authReturnPath } from "@/lib/auth-links";
import { signUpPasswordError } from "@/lib/password-strength";
import type { MessageKey } from "@/lib/i18n/messages";
import { getLocale } from "@/lib/i18n/server";
import { betterAuthRuntime, replacePassword, settingsGrantSeconds } from "@/lib/better-auth/config";
import { logMailFailure, mayReceive } from "@/lib/better-auth/mail";
import { parseSetCookieHeader, toCookieOptions } from "better-auth/cookies";
import { CODE_TTL_SECONDS, RESEND_COOLDOWN_SECONDS, normalizeCode, withinResendPause } from "@/lib/better-auth/sign-in-code-core";
import { forgetCode, liveFor, tryCode } from "@/lib/better-auth/sign-in-code-store";
import { clearCode, codeStore, readCode, redeemSignIn, writeCode, type CodeKind } from "@/lib/better-auth/sign-in-code";
import { authSession, currentAccount } from "@/lib/better-auth/viewer";
import { betterAccount, withActiveMailbox } from "@/lib/better-auth/account";
import { takeAuthBudget } from "@/lib/better-auth/throttle";
import { SETTINGS_PROOF_COOKIE, checkSettingsProof } from "@/lib/better-auth/settings-proof";

export type AuthState = { error?: MessageKey; info?: MessageKey; step?: "code"; waitSeconds?: number; at?: number; next?: string };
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
async function sendCode(kind: CodeKind, email: string, next: string, settingsSubject?: string): Promise<AuthState> {
  const { auth, mailConfig } = betterAuthRuntime();
  const now = Math.floor(Date.now() / 1000);
  const previous = await readCode(kind);
  if (previous && withinResendPause(previous.issuedSec, now)) {
    return { step: "code", info: CODE_NOTICE, waitSeconds: RESEND_COOLDOWN_SECONDS - (now - previous.issuedSec), at: Date.now(), next };
  }
  const cookieKey = await writeCode(kind, previous?.cookieKey);
  const browser = Buffer.from(JSON.stringify([randomBytes(32).toString("base64url"), email])).toString("base64url");
  const store = await cookies();
  const locale = await getLocale();
  const cookieOptions = { httpOnly: true, secure: appOrigin().startsWith("https:"),
    sameSite: "lax" as const, path: "/auth/callback", maxAge: CODE_TTL_SECONDS };
  store.set("bh-link-intent", browser, cookieOptions);
  store.set(AUTH_RETURN_COOKIE, next, cookieOptions);
  const state: AuthState = { step: "code", info: CODE_NOTICE, waitSeconds: RESEND_COOLDOWN_SECONDS, at: Date.now(), next };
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
          body: { email, metadata: { browser, settingsSubject, locale, cookieKey } },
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
  if (!email) return { error: "emailInvalid" };
  // "Forgot your password" is the same code, and it lands on Settings, where the new password is set.
  return sendCode("sign-in", email, formData.get("forgot") ? "/settings" : authReturnPath(formData.get("next")));
}

/** Types a code on the page that asked for it. Every way to fail says the same thing. */
async function checkCode(kind: CodeKind, formData: FormData, subject?: string): Promise<AuthState | "ok"> {
  const failed: AuthState = { step: "code", error: "codeWrong", at: Date.now() };
  const code = normalizeCode(formData.get("code"));
  const cookie = await readCode(kind);
  // Something that cannot be a code (wrong length or characters) is not a try: it never reaches the code row.
  if (!code || !cookie) return failed;
  const taken = await tryCode(codeStore(), cookie.cookieKey, code, subject ?? "sign-in");
  if (taken.status !== "ok") return failed;
  const redeemed = await redeemSignIn({ token: taken.token, email: taken.email, subject, headers: await headers() });
  if (!redeemed) return failed;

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
  if (!email || !password || password.length > 128) return { error: PASSWORD_ERROR };
  const { auth } = betterAuthRuntime();

  try {
    if (!await takeAuthBudget("password", email)) return { error: PASSWORD_ERROR };
    const result = await withActiveMailbox(email, async () => {
      const result = await auth.api.signInEmail({ headers: await headers(), body: { email, password } });
      return betterAccount(result.user.id);
    });
    if (!result) return { error: PASSWORD_ERROR };
  } catch {
    return { error: PASSWORD_ERROR };
  }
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
  redirect("/settings");
}

export async function setPasswordAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const session = await authSession();
  if (!session?.user.emailVerified || !await currentAccount()) redirect("/login?next=%2Fsettings");

  const password = String(formData.get("password") ?? "");
  const passwordError = signUpPasswordError(password, session.user.email);
  if (passwordError) return { error: passwordError };
  if (password !== formData.get("confirm")) return { error: "passwordMismatch" };
  if (!await checkSettingsProof(session.user.id, session.session.token, true)) {
    return { error: "verifyBeforeSaving" };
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
    return { error: "passwordSaveFailed" };
  }

  if (replaced) redirect("/login?next=%2Fsettings");
  redirect("/settings?password=enabled");
}
