import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { AUTH_RETURN_COOKIE, authReturnPath, loginPath } from "@/lib/auth-links";
import { createClient } from "@/lib/supabase/server";

function finish(location: string) {
  // Browser-relative: a reverse proxy's internal host never enters Location.
  return new NextResponse(null, {
    status: 303,
    headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const cookieStore = await cookies();
  const next = authReturnPath(cookieStore.get(AUTH_RETURN_COOKIE)?.value);
  const code = params.get("code");
  if (code && !params.has("error")) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      cookieStore.set(AUTH_RETURN_COOKIE, "", { path: "/auth/callback", maxAge: 0 });
      return finish(next);
    }
  }
  return finish(loginPath(next, "link"));
}
