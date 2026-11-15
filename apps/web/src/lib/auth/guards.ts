import { redirect } from "next/navigation";
import { fetchUserRoles } from "./profile";
import type { AccessRequirement, AppRole } from "./roles";
import { SIGNED_IN_ACCOUNT, satisfiesRequirement } from "./roles";
import { createClient } from "@/lib/supabase/server";

/**
 * Server-side gate for protected layouts/pages.
 * Complements middleware so nested /app, /studio, and /mod routes stay closed.
 * `"signed-in-account"` admits any signed-in account (HERO-45 own media);
 * role arrays keep their existing meaning (e.g. `["moderator"]`).
 */
export async function requireRolesOrRedirect(
  allowed: AccessRequirement,
  options?: { nextPath?: string },
): Promise<{ userId: string; roles: AppRole[] }> {
  const nextPath = options?.nextPath ?? "/app";
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect(`/sign-in?next=${encodeURIComponent(nextPath)}`);
  }

  if (allowed === SIGNED_IN_ACCOUNT) {
    // Mirror public.can_manage_own_media(): a non-anonymous account with a
    // profile row. Fails closed when the profile cannot be read. RLS remains
    // the authoritative backend check.
    const signIn = `/sign-in?next=${encodeURIComponent(nextPath)}`;
    if (user.is_anonymous === true) {
      redirect(signIn);
    }
    const { data: profile, error } = await supabase
      .from("profiles")
      .select("id")
      .eq("id", user.id)
      .maybeSingle();
    if (error || !profile) {
      redirect(signIn);
    }
  }

  const roles = await fetchUserRoles(supabase, user.id);
  if (!satisfiesRequirement(allowed, roles)) {
    if (roles.length === 0) {
      redirect("/onboarding/role");
    }
    redirect("/onboarding/role?error=wrong-role");
  }

  return { userId: user.id, roles };
}
