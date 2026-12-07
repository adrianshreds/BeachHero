import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { appOrigin, AUTH_RETURN_COOKIE, authReturnPath, loginPath } from "@/lib/auth-links";
import { betterAccount, prepareEmailSignIn, withActiveMailbox } from "@/lib/better-auth/account";
import { betterAuthRuntime, proofSignature, settingsGrantSeconds, validSignature } from "@/lib/better-auth/config";
import { linkRefusalLine, refusalError, type LinkRefusal } from "@/lib/better-auth/link-diagnostics";
import { issueSettingsProof, SETTINGS_PROOF_COOKIE } from "@/lib/better-auth/settings-proof";

function finish(location: string) {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const store = await cookies();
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
  if (!browserProof || !validSignature(browserProof, proofSignature("browser-link", browser, token, purpose))) {
    return refuse("bad-browser-proof");
  }
  if (subject && (!settingsProof || !validSignature(settingsProof, proofSignature("settings-link", subject, token)))) {
    return refuse("bad-settings-proof");
  }

  try {
    const [, email]: [string, unknown] = JSON.parse(Buffer.from(browser, "base64url").toString());
    if (typeof email !== "string") return refuse("bad-intent");

    const result = await withActiveMailbox(email, async () => {
      const { auth } = betterAuthRuntime();
      const verified = await auth.api.magicLinkVerify({
        query: { token }, headers: request.headers, asResponse: true,
      });
      if (!verified.ok) return null;

      const result = await verified.json();
      if (!result.user?.emailVerified || result.user.email !== email || typeof result.token !== "string" ||
          (subject && result.user.id !== subject)) return null;
      if (subject && !await betterAccount(subject)) return null;
      // There are no native accounts to link: anything but a ready account is refused.
      const state = subject ? "ready" : await prepareEmailSignIn(result.user.id);
      if (state === "blocked" || state === "prove") return null;

      const grant = subject ? await issueSettingsProof(subject, result.token) : null;
      const response = finish(grant ? "/settings" : next);
      const options = { httpOnly: true, secure: appOrigin().startsWith("https:"), sameSite: "lax" as const };
      response.cookies.set("bh-link-intent", "", { path: "/auth/callback", maxAge: 0 });
      response.cookies.set(AUTH_RETURN_COOKIE, "", { path: "/auth/callback", maxAge: 0 });
      response.cookies.set(SETTINGS_PROOF_COOKIE, grant ?? "", {
        ...options, path: "/", maxAge: grant ? settingsGrantSeconds : 0,
      });
      for (const cookie of verified.headers.getSetCookie()) response.headers.append("Set-Cookie", cookie);
      return response;
    });
    return result ?? refuse("not-accepted");
  } catch {
    return refuse("not-accepted");
  }
}
