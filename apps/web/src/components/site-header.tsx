import {
  SiteHeaderClient,
  type HeaderAccount,
} from "@/components/site-header-client";
import { fetchProfile, fetchUserRoles } from "@/lib/auth/profile";
import { createClient } from "@/lib/supabase/server";

async function loadHeaderAccount(): Promise<HeaderAccount | null> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) {
    return null;
  }

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return null;
    }

    const [profile, roles] = await Promise.all([
      fetchProfile(supabase, user.id),
      fetchUserRoles(supabase, user.id),
    ]);
    const displayName = profile?.display_name?.trim();
    return {
      displayName: displayName && displayName.length > 0 ? displayName : "Account",
      roles,
    };
  } catch {
    return null;
  }
}

export async function SiteHeader() {
  const account = await loadHeaderAccount();
  return <SiteHeaderClient account={account} />;
}
