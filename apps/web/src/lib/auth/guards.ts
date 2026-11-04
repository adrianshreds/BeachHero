import { redirect } from "next/navigation";
import { fetchUserRoles } from "./profile";
import type { AppRole } from "./roles";
import { createClient } from "@/lib/supabase/server";

/**
 * Server-side gate for protected layouts/pages.
 * Complements middleware so nested /app, /studio, and /mod routes stay closed.
 */
export async function requireRolesOrRedirect(
  allowed: AppRole[],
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

  const roles = await fetchUserRoles(supabase, user.id);
  const { data: profile } = await supabase
    .from("profiles")
    .select("adult_confirmed_at")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile?.adult_confirmed_at) {
    redirect("/onboarding/role");
  }
  if (!allowed.some((role) => roles.includes(role))) {
    if (roles.length === 0) {
      redirect("/onboarding/role");
    }
    redirect("/onboarding/role?error=wrong-role");
  }

  return { userId: user.id, roles };
}
