import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { AppRole } from "./roles";
import { homePathForRoles, isAppRole } from "./roles";
import { userHasPasswordEnabled } from "./password";

export type ProfileRow = {
  id: string;
  display_name: string | null;
  primary_role: AppRole | null;
  password_prompt_dismissed_at: string | null;
  matching_opt_in: boolean;
};

export async function fetchUserRoles(
  supabase: SupabaseClient,
  userId: string,
): Promise<AppRole[]> {
  const { data, error } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", userId);

  if (error || !data) {
    return [];
  }

  return data
    .map((row) => row.role)
    .filter((role): role is AppRole => typeof role === "string" && isAppRole(role));
}

export async function fetchProfile(
  supabase: SupabaseClient,
  userId: string,
): Promise<ProfileRow | null> {
  const { data, error } = await supabase
    .from("profiles")
    .select(
      "id, display_name, primary_role, password_prompt_dismissed_at, matching_opt_in",
    )
    .eq("id", userId)
    .maybeSingle();

  if (error || !data) {
    return null;
  }

  return data as ProfileRow;
}

export async function resolvePostAuthPath(
  supabase: SupabaseClient,
  user: User,
): Promise<string> {
  const roles = await fetchUserRoles(supabase, user.id);
  if (roles.length === 0) {
    return "/onboarding/role";
  }
  return homePathForRoles(roles);
}

export function shouldShowPasswordPrompt(
  user: User,
  profile: ProfileRow | null,
): boolean {
  if (userHasPasswordEnabled(user)) {
    return false;
  }
  return !profile?.password_prompt_dismissed_at;
}
