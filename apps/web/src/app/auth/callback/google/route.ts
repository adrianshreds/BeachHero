import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { appOrigin, AUTH_RETURN_COOKIE, loginPath } from "@/lib/auth-links";
import { signInWithGoogle } from "@/lib/better-auth/google-account";
import { googleConfig, googleCookie, readGoogleIntent, sealGoogleLink } from "@/lib/better-auth/google-intent";
import { verifyGoogleCode } from "@/lib/better-auth/google-provider";
import { authSession } from "@/lib/better-auth/viewer";
import { SETTINGS_PROOF_COOKIE } from "@/lib/better-auth/settings-proof";
import { clearedCodeCookies } from "@/lib/better-auth/sign-in-code";
import { validSignature } from "@/lib/better-auth/config";

export async function GET(request: Request) {
  const store = await cookies();
  const intentCookie = googleCookie("intent");
  const intent = await readGoogleIntent(store.get(intentCookie.name)?.value);
  const next = intent?.next ?? "/upload";
  const params = new URL(request.url).searchParams;
  const state = params.get("state");

  function finish(location: string, clearIntent = true) {
    const response = new NextResponse(null, {
      status: 303,
      headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
    if (clearIntent) response.cookies.set(intentCookie.name, "", { ...intentCookie.options, maxAge: 0 });
    return response;
  }
  const failed = loginPath(next, "google");
  // An unrelated callback must not end the Google sign-in currently open in another tab.
  if (!intent || !state || state.length !== 43 || !validSignature(state, intent.state)) return finish(failed, false);
  if (params.get("error") === "access_denied") return finish(loginPath(next, "google-cancelled"));
  const code = params.get("code");
  const client = googleConfig();
  if (!client || params.has("error") || !code || code.length > 2048) return finish(failed);

  try {
    if ((await authSession())?.user) return finish(next);
    const verified = await verifyGoogleCode(client, code, intent);
    if (!verified) return finish(failed);
    const result = await signInWithGoogle(verified.identity, verified.authoritative, request.headers);
    if (result === "verify-email") {
      const response = finish(loginPath(next, "google-verify-email"));
      const link = googleCookie("link");
      response.cookies.set(link.name, await sealGoogleLink(verified.identity), link.options);
      return response;
    }
    if (!result?.length) return finish(failed);

    const response = finish(next);
    response.cookies.set("bh-link-intent", "", { path: "/auth/callback", maxAge: 0 });
    response.cookies.set(AUTH_RETURN_COOKIE, "", { path: "/auth/callback", maxAge: 0 });
    response.cookies.set(SETTINGS_PROOF_COOKIE, "", { path: "/", httpOnly: true, sameSite: "lax", secure: appOrigin().startsWith("https:"), maxAge: 0 });
    for (const cookie of clearedCodeCookies()) response.headers.append("Set-Cookie", cookie);
    for (const cookie of result) response.headers.append("Set-Cookie", cookie);
    return response;
  } catch {
    // Never log callback parameters, Google tokens, or raw provider/adapter errors.
    return finish(failed);
  }
}
