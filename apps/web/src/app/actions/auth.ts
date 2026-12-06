"use server";

import { randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { appOrigin, AUTH_RETURN_COOKIE, authReturnPath } from "@/lib/auth-links";
import { signUpPasswordError } from "@/lib/auth-password";
import type { MessageKey } from "@/lib/i18n/messages";
import { getLocale } from "@/lib/i18n/server";
import { betterAuthRuntime, proofSignature, replacePassword } from "@/lib/better-auth/config";
import { logMailFailure, mayReceive } from "@/lib/better-auth/mail";
import { authSession, currentAccount } from "@/lib/better-auth/viewer";
import { betterAccount, withActiveMailbox } from "@/lib/better-auth/account";
import { takeAuthBudget } from "@/lib/better-auth/throttle";
import { LEGACY_CALLBACK, LEGACY_INTENT_COOKIE, nativeLinkClient, saveNativeChallenge } from "@/lib/better-auth/legacy-link";
import { SETTINGS_PROOF_COOKIE, checkSettingsProof } from "@/lib/better-auth/settings-proof";

export type AuthState = { error?: MessageKey; info?: MessageKey };
const LINK_NOTICE = "linkNotice" as const;
const NATIVE_LINK_NOTICE = "nativeLinkNotice" as const;
const PASSWORD_ERROR = "passwordError" as const;

function emailAddress(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

async function sendLink(email: string, next: string, settingsSubject?: string, linkExisting = false) {
  const { auth, mailConfig } = betterAuthRuntime();
  const browser = Buffer.from(JSON.stringify([randomBytes(32).toString("base64url"), email])).toString("base64url");
  const store = await cookies();
  const locale = await getLocale();
  const cookieOptions = { httpOnly: true, secure: appOrigin().startsWith("https:"),
    sameSite: "lax" as const, path: "/auth/callback", maxAge: 600 };
  store.set("bh-link-intent", browser, cookieOptions);
  store.set(AUTH_RETURN_COOKIE, next, cookieOptions);
  try {
    // The allowance is spent first, and an address that is not approved gets
    // the same notice and no email, so the page shows nothing about the list.
    if (await takeAuthBudget("mail", email)) {
      if (!mayReceive(mailConfig, email)) {
        logMailFailure("not-allowed");
        return { info: LINK_NOTICE };
      }
      await withActiveMailbox(email, async () => {
        await auth.api.signInMagicLink({
          headers: await headers(),
          body: { email, metadata: { browser, settingsSubject, linkExisting, locale } },
        });
      });
    }
  } catch {
    // Account, delivery, and rate-limit state are private.
  }
  return { info: LINK_NOTICE };
}

export async function emailLinkAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const email = emailAddress(formData);
  if (!email) return { error: "emailInvalid" };
  return sendLink(email, authReturnPath(formData.get("next")), undefined, formData.get("linkExisting") === "yes");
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

export async function sendSettingsLinkAction(): Promise<AuthState> {
  const session = await authSession();
  if (!session?.user.emailVerified || !await currentAccount()) redirect("/login?next=%2Fsettings");
  return sendLink(session.user.email, "/settings", session.user.id);
}

export async function setPasswordAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const session = await authSession();
  if (!session?.user.emailVerified || !await currentAccount()) redirect("/login?next=%2Fsettings");

  const password = String(formData.get("password") ?? "");
  const passwordError = signUpPasswordError(password);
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

export async function sendLegacyLinkAction(): Promise<AuthState> {
  const session = await authSession();
  const store = await cookies();
  if (!session?.user.emailVerified || store.get(LEGACY_INTENT_COOKIE)?.value !==
      proofSignature("legacy-intent", session.user.id, session.session.token)) {
    redirect("/login");
  }
  const email = session.user.email.toLowerCase();
  try {
    const { mailConfig } = betterAuthRuntime();
    if (await takeAuthBudget("mail", email) && mayReceive(mailConfig, email)) {
      await withActiveMailbox(email, async () => {
        const native = nativeLinkClient();
        const { error } = await native.client.auth.signInWithOtp({
          email, options: { shouldCreateUser: false, emailRedirectTo: appOrigin() + LEGACY_CALLBACK },
        });
        const verifier = native.verifier();
        if (!error && verifier) await saveNativeChallenge(session.user.id, session.session.token, verifier);
      });
    }
  } catch {
    // Report the same result for unknown addresses, throttling and failed delivery.
  }
  return { info: NATIVE_LINK_NOTICE };
}
