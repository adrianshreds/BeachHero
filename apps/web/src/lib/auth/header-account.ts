import { unstable_rethrow } from "next/navigation";
import { fetchUserRoles } from "./profile";
import { canAccessPath, type AppRole } from "./roles";
import { createClient } from "@/lib/supabase/server";

export type HeaderAccountLink = { href: string; label: string };

/**
 * Account destinations the shared header may offer a signed-in account, in
 * display order. Each is filtered through the same canAccessPath() rule the
 * proxy and layout guards use, so the header never links to a page that
 * would bounce this account. Access rules themselves are unchanged; RLS stays
 * the authoritative backend check.
 */
const ACCOUNT_LINKS: readonly HeaderAccountLink[] = [
  { href: "/app/footage", label: "Your Footage" },
  { href: "/studio", label: "Studio" },
  { href: "/mod", label: "Moderation" },
  { href: "/settings/security", label: "Account" },
];

export function accountLinksForRoles(
  roles: readonly AppRole[],
): HeaderAccountLink[] {
  return ACCOUNT_LINKS.filter((link) =>
    canAccessPath(link.href, [...roles]),
  ).map((link) => ({ ...link }));
}

/**
 * Per-request header account state. Returns null (show "Sign in") for guests,
 * anonymous Supabase sessions, or when the session cannot be read. Never
 * cached: it is evaluated for every request so one account's links cannot be
 * served to another session.
 */
export async function loadHeaderAccountLinks(
  getClient: typeof createClient = createClient,
): Promise<HeaderAccountLink[] | null> {
  try {
    const supabase = await getClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user || user.is_anonymous === true) {
      return null;
    }
    const roles = await fetchUserRoles(supabase, user.id);
    return accountLinksForRoles(roles);
  } catch (error) {
    // Let Next.js prerender/dynamic signals through; anything else (missing
    // Supabase env, network failure) falls back to the guest header.
    unstable_rethrow(error);
    return null;
  }
}
