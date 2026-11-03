import { NextResponse, type NextRequest } from "next/server";
import { resolveInviteToken } from "@/lib/referrals/prefill";
import { createClient } from "@/lib/supabase/server";

type RouteContext = {
  params: Promise<{ token: string }>;
};

const HASH_COOKIE = "bh_invite_hash";

function inviteHashCookie(tokenHash: string) {
  return {
    name: HASH_COOKIE,
    value: tokenHash,
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24,
  };
}

/**
 * Supported cookie boundary for invite claims (Route Handler).
 * Re-resolves the path token, stores only the SHA-256 hash, then redirects.
 */
export async function GET(request: NextRequest, context: RouteContext) {
  const { token } = await context.params;
  const origin = request.nextUrl.origin;

  const prefill = await resolveInviteToken(token);
  if (!prefill) {
    const invalid = NextResponse.redirect(new URL("/invite/invalid", origin));
    invalid.cookies.set({
      name: HASH_COOKIE,
      value: "",
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 0,
    });
    return invalid;
  }

  let destination = new URL("/onboarding/find-footage", origin);
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      destination = new URL("/sign-in", origin);
      destination.searchParams.set("next", "/onboarding/find-footage");
    }
  } catch {
    destination = new URL("/sign-in", origin);
    destination.searchParams.set("next", "/onboarding/find-footage");
  }

  const response = NextResponse.redirect(destination);
  response.cookies.set(inviteHashCookie(prefill.tokenHash));
  return response;
}
