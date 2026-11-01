import { NextResponse, type NextRequest } from "next/server";
import { canAccessPath, type AppRole, isAppRole } from "@/lib/auth/roles";
import { updateSession } from "@/lib/supabase/middleware";

const PROTECTED_PREFIXES = [
  "/app",
  "/studio",
  "/mod",
  "/onboarding",
  "/settings",
] as const;

function isProtected(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Public marketing and auth entry stay open.
  if (
    pathname.startsWith("/sign-in") ||
    pathname.startsWith("/auth") ||
    pathname.startsWith("/beaches") ||
    pathname.startsWith("/photographers") ||
    pathname.startsWith("/rankings") ||
    pathname.startsWith("/privacy") ||
    pathname.startsWith("/invite")
  ) {
    try {
      const { supabaseResponse } = await updateSession(request);
      return supabaseResponse;
    } catch {
      return NextResponse.next();
    }
  }

  let user = null;
  let supabase = null;
  let supabaseResponse = NextResponse.next({ request });

  try {
    const session = await updateSession(request);
    user = session.user;
    supabase = session.supabase;
    supabaseResponse = session.supabaseResponse;
  } catch {
    if (isProtected(pathname)) {
      const url = request.nextUrl.clone();
      url.pathname = "/sign-in";
      url.searchParams.set("next", pathname);
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  if (isProtected(pathname) && !user) {
    const url = request.nextUrl.clone();
    url.pathname = "/sign-in";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  if (user && supabase && (pathname.startsWith("/app") || pathname.startsWith("/studio") || pathname.startsWith("/mod"))) {
    const { data } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", user.id);

    const roles = (data ?? [])
      .map((row) => row.role)
      .filter((role): role is AppRole => typeof role === "string" && isAppRole(role));

    if (roles.length === 0) {
      const url = request.nextUrl.clone();
      url.pathname = "/onboarding/role";
      return NextResponse.redirect(url);
    }

    if (!canAccessPath(pathname, roles)) {
      const url = request.nextUrl.clone();
      url.pathname = "/onboarding/role";
      url.searchParams.set("error", "wrong-role");
      return NextResponse.redirect(url);
    }
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
