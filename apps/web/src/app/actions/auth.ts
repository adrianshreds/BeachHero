"use server";

import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { appOrigin, AUTH_RETURN_COOKIE, authReturnPath } from "@/lib/auth-links";
import { signUpPasswordError } from "@/lib/auth-password";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

export type AuthState = { error?: string; info?: string };

const LINK_NOTICE = "Check your email for a sign-in link. Open it in this browser. If it doesn’t arrive, check spam or try again in a few minutes.";
const PASSWORD_ERROR = "Could not sign in with that password. Use an email link to sign in.";

function emailAddress(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
}

export async function emailLinkAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const email = emailAddress(formData);
  if (!email) return { error: "Enter a valid email address." };
  const origin = appOrigin();
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: true, emailRedirectTo: `${origin}/auth/callback` },
  });
  if (!error) {
    (await cookies()).set(AUTH_RETURN_COOKIE, authReturnPath(formData.get("next")), {
      httpOnly: true, secure: origin.startsWith("https:"), sameSite: "lax", path: "/auth/callback", maxAge: 3600,
    });
  }
  // Give the same response for new, returning, rate-limited and rejected addresses.
  return { info: LINK_NOTICE };
}

export async function passwordSignInAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const email = emailAddress(formData);
  const password = String(formData.get("password") ?? "");
  if (!email || !password) return { error: PASSWORD_ERROR };
  // Check the protected opt-in before a password session can reach browser cookies,
  // even if the project's access-token hook was not enabled.
  const attempt = createSupabaseClient(getPublicSupabaseUrl(), getPublicSupabaseKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await attempt.auth.signInWithPassword({ email, password });
  if (error || !data.session) return { error: PASSWORD_ERROR };
  const { data: enabled } = await attempt.rpc("password_login_enabled");
  if (enabled !== true) {
    await attempt.auth.signOut({ scope: "local" });
    return { error: PASSWORD_ERROR };
  }
  const supabase = await createClient();
  const { error: sessionError } = await supabase.auth.setSession(data.session);
  if (sessionError) return { error: PASSWORD_ERROR };
  redirect(authReturnPath(formData.get("next")));
}

export async function setPasswordAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=%2Fsettings");

  const password = String(formData.get("password") ?? "");
  const passwordError = signUpPasswordError(password);
  if (passwordError) return { error: passwordError };
  if (password !== formData.get("confirm")) return { error: "Enter the same password in both fields." };

  const { data: started } = await supabase.rpc("begin_password_setup");
  if (started !== true) return { error: "Could not start password setup. Try again." };
  const { error } = await supabase.auth.updateUser({ password });
  if (error?.code === "reauthentication_needed") {
    return { error: "Sign out and use a fresh email link, then try setting your password again." };
  }
  if (error?.code === "same_password" || error?.code === "weak_password") {
    return { error: "Choose a different password that meets the requirements." };
  }
  if (error) return { error: "Could not set your password. Try again, or use an email link." };

  const { data: finished } = await supabase.rpc("finish_password_setup");
  if (finished !== true) return { error: "Password sign-in could not be enabled. Choose a new password and try again." };
  redirect("/settings?password=enabled");
}
