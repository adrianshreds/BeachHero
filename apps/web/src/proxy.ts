import { NextResponse, type NextRequest } from "next/server";
import { appOrigin, loginPath } from "@/lib/auth-links";
import { betterAccount } from "@/lib/better-auth/account";
import { hostedRuntime, ingressClient } from "@/lib/runtime-policy";
import { betterAuthRuntime } from "@/lib/better-auth/config";

export async function proxy(request: NextRequest) {
  if (hostedRuntime() && !ingressClient(request.headers)) return new NextResponse(null, { status: 403 });
  const { pathname, search } = request.nextUrl;
  if (!/^\/(?:upload|me|mod|settings)(?:\/|$)/.test(pathname)) return NextResponse.next();
  let signedOut = false;
  try {
    const { auth } = betterAuthRuntime();
    const session = await auth.api.getSession({ headers: request.headers, query: { disableCookieCache: true } });
    if (session?.user.emailVerified && await betterAccount(session.user.id)) return NextResponse.next();
    signedOut = true;
  } catch {
    // Signed-in pages fail closed if sessions cannot be verified. A submission ends here, retryable: a redirect
    // would carry it (a 307 keeps the method and body) to sign-in and run it there once sessions recover, without
    // the owner asking again (HERO-30). Page visits still go to sign-in.
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new NextResponse("Could not check your sign-in. Nothing was changed; try again.", {
        status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "5", "Content-Type": "text/plain; charset=utf-8" },
      });
    }
  }
  // The open Upload form's Server Actions check the session themselves and answer "sign in again". Redirected, that
  // answer reaches the form as an unreadable page, read as a connection failure (HERO-30). They go through without the
  // ended session's cookie: an action that cleared it would re-render Upload into this redirect and lose the form.
  if (signedOut && request.method === "POST" && pathname === "/upload" && request.headers.has("next-action")) {
    const headers = new Headers(request.headers);
    const cookies = (headers.get("cookie") ?? "").split(";").filter((pair) => pair.trim() && !/session_(?:token|data)$/.test(pair.split("=")[0].trim()));
    if (cookies.length) headers.set("cookie", cookies.join(";"));
    else headers.delete("cookie");
    return NextResponse.next({ request: { headers } });
  }
  return NextResponse.redirect(new URL(loginPath(pathname + search), appOrigin()));
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|api/upload/).*)"],
};
