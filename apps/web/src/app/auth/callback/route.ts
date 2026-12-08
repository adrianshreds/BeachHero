import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { appOrigin, AUTH_RETURN_COOKIE, authReturnPath, loginPath } from "@/lib/auth-links";
import { proofSignature, settingsGrantSeconds, validSignature } from "@/lib/better-auth/config";
import { linkRefusalLine, refusalError, type LinkRefusal } from "@/lib/better-auth/link-diagnostics";
import { SETTINGS_PROOF_COOKIE } from "@/lib/better-auth/settings-proof";
import { clearedCodeCookies, codeStore, redeemSignIn } from "@/lib/better-auth/sign-in-code";
import { matchLink } from "@/lib/better-auth/sign-in-code-store";

function finish(location: string) {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const store = await cookies();
  // Only for a refusal, which knows nothing about the code: an accepted button goes where its own request said.
  const next = authReturnPath(store.get(AUTH_RETURN_COOKIE)?.value);
  const token = params.get("token");
  const browser = store.get("bh-link-intent")?.value;
  const browserProof = params.get("browser");
  const subject = params.get("settings");
  const settingsProof = params.get("proof");
  const purpose = subject ?? "sign-in";
  // Which message the person sees depends only on checks that need no database and say nothing about the token:
  // a link opened outside the browser that asked for it is told so, whatever the token.
  const refuse = (reason: LinkRefusal) => {
    console.error(linkRefusalLine(reason, request.headers.get("user-agent")));
    return finish(loginPath(next, refusalError(reason)));
  };

  if (!token || token.length > 128) return refuse("bad-token");
  if (!browser) return refuse("no-cookie");
  // The binding is an opaque keyed value (see sendCode); anything else is not one this site set.
  if (!/^[A-Za-z0-9_-]{43}$/.test(browser)) return refuse("bad-intent");
  if (!browserProof || !validSignature(browserProof, proofSignature("browser-link", browser, token, purpose))) {
    return refuse("bad-browser-proof");
  }
  if (subject && (!settingsProof || !validSignature(settingsProof, proofSignature("settings-link", subject, token)))) {
    return refuse("bad-settings-proof");
  }

  try {
    // The checks above need no database and say nothing about the token, so a scanner or a mail app's own
    // browser (which has no cookie) is turned away before anything is used up. Only now is the code row looked up:
    // the link works for the token this browser's live row holds, for its purpose, and once (it is used up inside
    // the sign-in, under the mailbox lock). The address and the destination are the ones sealed in that row. Every
    // row issued since destinations were sealed carries one; only a row from before that falls back to the cookie.
    const taken = await matchLink(codeStore(), browser, token, purpose);
    if (!taken) return refuse("not-accepted");
    const destination = subject ? "/settings" : authReturnPath(taken.next ?? next);
    const redeemed = await redeemSignIn({
      token: taken.token, email: taken.email, subject: subject ?? undefined, headers: request.headers, spend: taken.spend,
    });
    // A passing fault before the code was used: the same button (or the code) works in a moment. No session, no
    // email; the sign-in page says so, and keeps this request's destination.
    if (redeemed.status === "busy") return finish(loginPath(destination, "busy"));
    if (redeemed.status !== "ok") return refuse("not-accepted");

    const response = finish(destination);
    const options = { httpOnly: true, secure: appOrigin().startsWith("https:"), sameSite: "lax" as const };
    response.cookies.set("bh-link-intent", "", { path: "/auth/callback", maxAge: 0 });
    response.cookies.set(AUTH_RETURN_COOKIE, "", { path: "/auth/callback", maxAge: 0 });
    response.cookies.set(SETTINGS_PROOF_COOKIE, redeemed.settingsGrant, { ...options, path: "/", maxAge: settingsGrantSeconds });
    for (const cookie of clearedCodeCookies()) response.headers.append("Set-Cookie", cookie);
    for (const cookie of redeemed.sessionCookies) response.headers.append("Set-Cookie", cookie);
    return response;
  } catch {
    return refuse("not-accepted");
  }
}
