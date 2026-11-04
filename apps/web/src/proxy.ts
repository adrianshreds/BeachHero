import { NextResponse, type NextRequest } from "next/server";
import {
  isProtectedPath,
  resolveProtectedAccess,
  type AppRole,
  isAppRole,
} from "@/lib/auth/roles";
import { updateSession } from "@/lib/supabase/middleware";

function applySearch(
  url: URL,
  search?: Record<string, string>,
): void {
  if (!search) return;
  for (const [key, value] of Object.entries(search)) {
    url.searchParams.set(key, value);
  }
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Public marketing and auth entry stay open (session refresh still runs).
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
    if (isProtectedPath(pathname)) {
      const url = request.nextUrl.clone();
      url.pathname = "/sign-in";
      url.searchParams.set("next", pathname);
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  let roles: AppRole[] = [];
  let adultConfirmed = false;
  if (user && supabase) {
    const { data } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", user.id);

    roles = (data ?? [])
      .map((row) => row.role)
      .filter(
        (role): role is AppRole =>
          typeof role === "string" && isAppRole(role),
      );

    const { data: profile } = await supabase
      .from("profiles")
      .select("adult_confirmed_at")
      .eq("id", user.id)
      .maybeSingle();
    adultConfirmed = Boolean(profile?.adult_confirmed_at);
  }

  const decision = resolveProtectedAccess({
    pathname,
    hasUser: Boolean(user),
    roles,
    adultConfirmed,
  });

  if (decision.type === "redirect") {
    const url = request.nextUrl.clone();
    url.pathname = decision.pathname;
    url.search = "";
    applySearch(url, decision.search);
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
