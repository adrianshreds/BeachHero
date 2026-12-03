import { NextResponse, type NextRequest } from "next/server";
import { appOrigin, loginPath } from "@/lib/auth-links";
import { betterAccount } from "@/lib/better-auth/account";
import { betterAuthRuntime } from "@/lib/better-auth/config";

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  try {
    const { auth } = betterAuthRuntime();
    const session = await auth.api.getSession({ headers: request.headers, query: { disableCookieCache: true } });
    if (session?.user.emailVerified && await betterAccount(session.user.id)) return NextResponse.next();
  } catch {
    // Signed-in pages fail closed if sessions cannot be verified.
  }
  return NextResponse.redirect(new URL(loginPath(pathname + search), appOrigin()));
}

export const config = {
  matcher: ["/upload/:path*", "/me/:path*", "/mod/:path*", "/settings/:path*"],
};
