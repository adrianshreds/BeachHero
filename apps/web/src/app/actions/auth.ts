"use server";

import type { User } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { normalizeDisplayName } from "@/lib/auth/display-name";
import {
  passwordsMatch,
  validatePassword,
} from "@/lib/auth/password";
import {
  fetchUserRoles,
  resolvePostAuthPath,
} from "@/lib/auth/profile";
import type { AppRole } from "@/lib/auth/roles";
import { canAccessPath, isAppRole } from "@/lib/auth/roles";
import {
  appendSafeNext,
  safeRedirectPath,
} from "@/lib/auth/safe-redirect";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export type AuthActionResult = {
  ok: boolean;
  message?: string;
  redirectTo?: string;
};

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

async function redirectAfterAuth(
  supabase: Awaited<ReturnType<typeof createClient>>,
  user: User,
  requestedNext: string | null,
): Promise<string> {
  const roles = await fetchUserRoles(supabase, user.id);
  if (roles.length === 0) {
    return "/onboarding/role";
  }

  const safeNext = safeRedirectPath(requestedNext);
  if (safeNext && canAccessPath(safeNext, roles)) {
    return safeNext;
  }

  return resolvePostAuthPath(supabase, user);
}

export async function sendEmailOtpAction(
  _prev: AuthActionResult | null,
  formData: FormData,
): Promise<AuthActionResult> {
  const email = normalizeEmail(String(formData.get("email") ?? ""));
  const next = safeRedirectPath(String(formData.get("next") ?? ""));
  if (!email || !email.includes("@")) {
    return { ok: false, message: "Enter a valid email address." };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      shouldCreateUser: true,
    },
  });

  // Same response whether the address is new or existing.
  if (error) {
    if (/rate|limit|frequency/i.test(error.message)) {
      return {
        ok: false,
        message: "Too many codes requested. Wait a moment and try again.",
      };
    }
    return {
      ok: false,
      message: "Could not send a code right now. Try again shortly.",
    };
  }

  return {
    ok: true,
    redirectTo: appendSafeNext(
      `/sign-in/verify?email=${encodeURIComponent(email)}`,
      next,
    ),
  };
}

export async function verifyEmailOtpAction(
  _prev: AuthActionResult | null,
  formData: FormData,
): Promise<AuthActionResult> {
  const email = normalizeEmail(String(formData.get("email") ?? ""));
  const token = String(formData.get("token") ?? "").trim();
  const requestedNext = safeRedirectPath(String(formData.get("next") ?? ""));

  if (!email || token.length < 6) {
    return { ok: false, message: "Enter the 6-digit code from your email." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({
    email,
    token,
    type: "email",
  });

  if (error || !data.user) {
    if (/expired/i.test(error?.message ?? "")) {
      return {
        ok: false,
        message: "That code expired. Request a new one.",
      };
    }
    return {
      ok: false,
      message: "Incorrect or expired code. Try again or resend.",
    };
  }

  const next = await redirectAfterAuth(supabase, data.user, requestedNext);
  revalidatePath("/", "layout");
  return { ok: true, redirectTo: next };
}

export async function signInWithPasswordAction(
  _prev: AuthActionResult | null,
  formData: FormData,
): Promise<AuthActionResult> {
  const email = normalizeEmail(String(formData.get("email") ?? ""));
  const password = String(formData.get("password") ?? "");
  const requestedNext = safeRedirectPath(String(formData.get("next") ?? ""));

  if (!email || !password) {
    return { ok: false, message: "Email and password are required." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error || !data.user) {
    return {
      ok: false,
      message: "Could not sign in with that email and password.",
    };
  }

  const next = await redirectAfterAuth(supabase, data.user, requestedNext);
  revalidatePath("/", "layout");
  return { ok: true, redirectTo: next };
}

export async function signOutAction(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  revalidatePath("/", "layout");
  redirect("/");
}

export async function selectRolesAction(
  _prev: AuthActionResult | null,
  formData: FormData,
): Promise<AuthActionResult> {
  const selected = formData.getAll("roles").map(String).filter(isAppRole);
  const roles = selected.filter((role) => role !== "moderator");
  const displayNameRaw = String(formData.get("display_name") ?? "");
  const adultConfirmed =
    formData.get("adult_confirmed") === "on" ||
    formData.get("adult_confirmed") === "true" ||
    formData.get("adult_confirmed") === "1";

  if (roles.length === 0) {
    return {
      ok: false,
      message: "Choose surfer, photographer, or both.",
    };
  }

  if (!adultConfirmed) {
    return {
      ok: false,
      message: "Confirm that you are 18 or older to use the BeachHero pilot.",
    };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { ok: false, message: "Sign in again to continue." };
  }

  const displayName = normalizeDisplayName(displayNameRaw, user.email);
  if (!displayName.ok) {
    return displayName;
  }

  // Server-only: verify signed-in user + checkbox, then set adult_confirmed_at
  // via service-role RPC (clients cannot call confirm_pilot_adult).
  const admin = createAdminClient();
  const { error: adultError } = await admin.rpc("confirm_pilot_adult", {
    p_user_id: user.id,
    p_confirm: true,
  });
  if (adultError) {
    return {
      ok: false,
      message: "Could not save your adult confirmation. Try again.",
    };
  }

  const primaryRole: AppRole = roles.includes("surfer")
    ? "surfer"
    : "photographer";

  const { error: profileError } = await supabase
    .from("profiles")
    .update({
      primary_role: primaryRole,
      display_name: displayName.value,
    })
    .eq("id", user.id);

  if (profileError) {
    return { ok: false, message: "Could not save your profile role." };
  }

  const { error: roleError } = await supabase.from("user_roles").upsert(
    roles.map((role) => ({
      user_id: user.id,
      role,
    })),
    { onConflict: "user_id,role" },
  );

  if (roleError) {
    return { ok: false, message: "Could not save your roles." };
  }

  revalidatePath("/", "layout");

  if (roles.includes("surfer")) {
    return { ok: true, redirectTo: "/onboarding/find-footage" };
  }

  return { ok: true, redirectTo: "/studio" };
}

export async function dismissPasswordPromptAction(): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in?next=/settings/security");
  }

  await supabase
    .from("profiles")
    .update({ password_prompt_dismissed_at: new Date().toISOString() })
    .eq("id", user.id);

  revalidatePath("/settings/security");
  redirect("/settings/security");
}

export async function setOptionalPasswordAction(
  _prev: AuthActionResult | null,
  formData: FormData,
): Promise<AuthActionResult> {
  const password = String(formData.get("password") ?? "");
  const confirmation = String(formData.get("confirmation") ?? "");

  const strength = validatePassword(password);
  if (!strength.ok) {
    return strength;
  }
  const match = passwordsMatch(password, confirmation);
  if (!match.ok) {
    return match;
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { ok: false, message: "Sign in required." };
  }

  const { error } = await supabase.auth.updateUser({
    password,
    data: { password_enabled: true },
  });

  if (error) {
    if (/reauth|recent/i.test(error.message)) {
      return {
        ok: false,
        message:
          "For security, verify with an email code again before setting a password.",
      };
    }
    return {
      ok: false,
      message: "Could not set password. Try again or use email-code sign-in.",
    };
  }

  revalidatePath("/settings/security");
  return { ok: true, message: "Password saved. Email-code sign-in still works." };
}

export async function skipFindFootageAction(): Promise<void> {
  redirect("/app");
}
