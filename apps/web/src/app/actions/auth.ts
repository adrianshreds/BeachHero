"use server";

import { randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { appOrigin, AUTH_RETURN_COOKIE, authReturnPath } from "@/lib/auth-links";
import { signUpPasswordError } from "@/lib/auth-password";
import { betterAuthRuntime, replacePassword } from "@/lib/better-auth/config";
import { authSession } from "@/lib/better-auth/viewer";
import { SETTINGS_PROOF_COOKIE, checkSettingsProof } from "@/lib/better-auth/settings-proof";

export type AuthState = { error?: string; info?: string };
const LINK_NOTICE = "Check your email for a sign-in link. Open it in this browser. If it doesn’t arrive, check spam or try again in a few minutes.";
const PASSWORD_ERROR = "Could not sign in with that password. Use an email link to sign in.";

function emailAddress(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

async function sendLink(email: string, next: string, settingsSubject?: string) {
  const { auth } = betterAuthRuntime();
  const browser = randomBytes(32).toString("base64url");
  try {
    await auth.api.signInMagicLink({
      headers: await headers(),
      body: { email, metadata: { browser, ...(settingsSubject ? { settingsSubject } : {}) } },
    });
    const store = await cookies();
    const cookieOptions = { httpOnly: true, secure: appOrigin().startsWith("https:"),
      sameSite: "lax" as const, path: "/auth/callback", maxAge: 600 };
    store.set("bh-link-intent", browser, cookieOptions);
    store.set(AUTH_RETURN_COOKIE, next, cookieOptions);
  } catch {
    // Account, delivery, and rate-limit state are private.
  }
  return { info: LINK_NOTICE };
}

export async function emailLinkAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const email = emailAddress(formData);
  if (!email) return { error: "Enter a valid email address." };
  return sendLink(email, authReturnPath(formData.get("next")));
}

export async function passwordSignInAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const email = emailAddress(formData);
  const password = String(formData.get("password") ?? "");
  if (!email || !password || password.length > 128) return { error: PASSWORD_ERROR };
  const { auth } = betterAuthRuntime();

  try {
    await auth.api.signInEmail({ headers: await headers(), body: { email, password } });
  } catch {
    return { error: PASSWORD_ERROR };
  }
  redirect(authReturnPath(formData.get("next")));
}

export async function sendSettingsLinkAction(): Promise<AuthState> {
  const session = await authSession();
  if (!session?.user.emailVerified) redirect("/login?next=%2Fsettings");
  return sendLink(session.user.email, "/settings", session.user.id);
}

export async function setPasswordAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const session = await authSession();
  if (!session?.user.emailVerified) redirect("/login?next=%2Fsettings");

  const password = String(formData.get("password") ?? "");
  const passwordError = signUpPasswordError(password);
  if (passwordError) return { error: passwordError };
  if (password !== formData.get("confirm")) return { error: "Enter the same password in both fields." };
  if (!await checkSettingsProof(session.user.id, session.session.token, true)) {
    return { error: "Verify your email from Settings before saving a password." };
  }

  (await cookies()).delete(SETTINGS_PROOF_COOKIE);
  const { auth } = betterAuthRuntime();
  let replaced = false;
  try {
    const accounts = await auth.api.listUserAccounts({ headers: await headers() });
    replaced = accounts.some((account) => account.providerId === "credential");
    if (replaced) await replacePassword(session.user.email, password);
    else await auth.api.setPassword({ body: { newPassword: password }, headers: await headers() });
  } catch {
    return { error: "Could not set your password. Verify your email again to retry." };
  }

  if (replaced) redirect("/login?next=%2Fsettings");
  redirect("/settings?password=enabled");
}
