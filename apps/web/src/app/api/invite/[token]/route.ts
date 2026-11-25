import { NextResponse, type NextRequest } from "next/server";
import { inviteDiscoveryPath } from "@/lib/referrals/invite-destination";
import { resolveInviteToken } from "@/lib/referrals/prefill";

type RouteContext = {
  params: Promise<{ token: string }>;
};

const HASH_COOKIE = "bh_invite_hash";

/** Expire any earlier invite hash: nothing in the simple MVP consumes it. */
function expiredInviteHashCookie() {
  return {
    name: HASH_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  };
}

/**
 * Invite Route Handler. Re-resolves the path token live (active / unexpired /
 * unrevoked). Invalid tokens go to /invite/invalid. Valid tokens open the
 * public gallery for the invite's beach and date: ordinary discovery, no
 * sign-in, and no entry into deferred footage matching.
 */
export async function GET(request: NextRequest, context: RouteContext) {
  const { token } = await context.params;
  const origin = request.nextUrl.origin;

  const prefill = await resolveInviteToken(token);
  const destination = prefill
    ? new URL(inviteDiscoveryPath(prefill), origin)
    : new URL("/invite/invalid", origin);

  const response = NextResponse.redirect(destination);
  response.cookies.set(expiredInviteHashCookie());
  return response;
}
