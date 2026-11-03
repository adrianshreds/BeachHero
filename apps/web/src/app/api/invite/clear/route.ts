import { NextResponse, type NextRequest } from "next/server";
import { INVITE_HASH_COOKIE } from "@/lib/referrals/prefill";

/**
 * Clears stale invite cookies. Supported mutation boundary (not a Server Component).
 */
export async function GET(request: NextRequest) {
  const next = request.nextUrl.searchParams.get("next");
  const destination =
    next && next.startsWith("/") && !next.startsWith("//")
      ? new URL(next, request.nextUrl.origin)
      : new URL("/onboarding/find-footage", request.nextUrl.origin);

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
