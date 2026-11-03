import "server-only";

import { redirect } from "next/navigation";
import { hasStaleInviteHashCookie } from "@/lib/referrals/prefill";

/**
 * If the invite hash cookie is present but invalid/revoked/expired, hand off
 * cleanup to the Route Handler (Server Components must not delete cookies).
 */
export async function redirectIfStaleInviteCookie(nextPath: string): Promise<void> {
  if (!(await hasStaleInviteHashCookie())) return;
  const safeNext =
    nextPath.startsWith("/") && !nextPath.startsWith("//")
      ? nextPath
      : "/onboarding/find-footage";
  redirect(`/api/invite/clear?next=${encodeURIComponent(safeNext)}`);
}
