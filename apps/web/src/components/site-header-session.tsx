import { signOutAction } from "@/app/actions/auth";
import { SiteHeader } from "@/components/site-header";
import { loadHeaderAccountLinks } from "@/lib/auth/header-account";

/**
 * Server wrapper for the shared header: reads the current session per request
 * (inside the root layout's Suspense boundary) and passes only the account
 * links this account may open, plus the existing sign-out action.
 */
export async function SiteHeaderSession() {
  const links = await loadHeaderAccountLinks();
  return (
    <SiteHeader account={links ? { links, signOutAction } : null} />
  );
}
