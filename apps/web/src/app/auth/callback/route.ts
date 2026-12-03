import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { appOrigin, AUTH_RETURN_COOKIE, authReturnPath, loginPath } from "@/lib/auth-links";
import { betterAccount, prepareEmailSignIn, withActiveMailbox } from "@/lib/better-auth/account";
import { betterAuthRuntime, proofSignature, settingsGrantSeconds, validSignature } from "@/lib/better-auth/config";
import { LEGACY_INTENT_COOKIE, LEGACY_PATH, LEGACY_RETURN_COOKIE } from "@/lib/better-auth/legacy-link";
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
  const linkExisting = params.get("intent") === "link-existing";
  const purpose = linkExisting ? "link-existing" : subject ?? "sign-in";
  const failure = loginPath(next, "link");

  if (!token || token.length > 128 || !browser || !browserProof ||
      !validSignature(browserProof, proofSignature("browser-link", browser, token, purpose))) {
    return finish(failure);
  }
  if (subject && (!settingsProof || !validSignature(settingsProof, proofSignature("settings-link", subject, token)))) {
    return finish(failure);
  }

  try {
    const [, email]: [string, unknown] = JSON.parse(Buffer.from(browser, "base64url").toString());
    if (typeof email !== "string") return finish(failure);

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
      const state = subject ? "ready" : linkExisting ? "prove" : await prepareEmailSignIn(result.user.id);
      if (state === "blocked") return null;
      const needsNativeProof = state === "prove";

      const grant = subject ? await issueSettingsProof(subject, result.token) : null;
      const response = finish(grant ? "/settings" : needsNativeProof ? LEGACY_PATH : next);
      const options = { httpOnly: true, secure: appOrigin().startsWith("https:"), sameSite: "lax" as const };
      response.cookies.set("bh-link-intent", "", { path: "/auth/callback", maxAge: 0 });
      response.cookies.set(AUTH_RETURN_COOKIE, "", { path: "/auth/callback", maxAge: 0 });
      response.cookies.set(SETTINGS_PROOF_COOKIE, grant ?? "", {
        ...options, path: "/", maxAge: grant ? settingsGrantSeconds : 0,
      });
      response.cookies.set(LEGACY_INTENT_COOKIE,
        needsNativeProof ? proofSignature("legacy-intent", result.user.id, result.token) : "",
        { ...options, path: LEGACY_PATH, maxAge: needsNativeProof ? 600 : 0 });
      response.cookies.set(LEGACY_RETURN_COOKIE, needsNativeProof ? next : "",
        { ...options, path: LEGACY_PATH, maxAge: needsNativeProof ? 600 : 0 });
      for (const cookie of verified.headers.getSetCookie()) response.headers.append("Set-Cookie", cookie);
      return response;
    });
    return result ?? finish(failure);
  } catch {
    return finish(failure);
  }
}
