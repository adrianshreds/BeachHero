import { NextResponse, type NextRequest } from "next/server";
import { INVITE_HASH_COOKIE } from "@/lib/referrals/prefill";
import { safeInviteClearDestination } from "@/lib/referrals/safe-invite-next";

/**
 * Clears stale invite cookies. Supported mutation boundary (not a Server Component).
 * `next` is allowlisted to onboarding find-footage paths only.
 */
export async function GET(request: NextRequest) {
  const next = request.nextUrl.searchParams.get("next");
  const destination = safeInviteClearDestination(next, request.nextUrl.origin);

  const response = NextResponse.redirect(destination);
  response.cookies.set({
    name: INVITE_HASH_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  response.cookies.set({
    name: "bh_invite_prefill",
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return response;
}
