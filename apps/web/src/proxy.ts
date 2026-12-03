import { NextResponse, type NextRequest } from "next/server";
import { appOrigin, loginPath } from "@/lib/auth-links";
import { updateSession } from "@/lib/supabase/middleware";

const SIGNED_IN_ONLY = ["/upload", "/me", "/mod", "/settings"];

function needsSignIn(pathname: string): boolean {
  return SIGNED_IN_ONLY.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function requireSignIn(next: string) {
  return NextResponse.redirect(new URL(loginPath(next), appOrigin()));
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  try {
    const { user, supabaseResponse } = await updateSession(request);
    if (!user && needsSignIn(pathname)) {
      const response = requireSignIn(pathname + search);
      for (const cookie of supabaseResponse.cookies.getAll()) response.cookies.set(cookie);
      return response;
    }
    return supabaseResponse;
  } catch {
    if (needsSignIn(pathname)) {
      return requireSignIn(pathname + search);
    }
    return NextResponse.next();
  }
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/media).*)"],
};
