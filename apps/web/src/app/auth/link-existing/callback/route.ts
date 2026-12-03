import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { authReturnPath } from "@/lib/auth-links";
import { linkNativeAccount, withActiveMailbox } from "@/lib/better-auth/account";
import { proofSignature } from "@/lib/better-auth/config";
import { consumeNativeChallenge, LEGACY_INTENT_COOKIE, LEGACY_PATH, LEGACY_RETURN_COOKIE, nativeLinkClient } from "@/lib/better-auth/legacy-link";
import { authSession } from "@/lib/better-auth/viewer";

function finish(location: string) {
  return new NextResponse(null, { status: 303,
    headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

export async function GET(request: Request) {
  const failure = `${LEGACY_PATH}?error=link`;
  const code = new URL(request.url).searchParams.get("code");
  const session = await authSession();
  const store = await cookies();
  if (!code || code.length > 128 || !session?.user.emailVerified ||
      store.get(LEGACY_INTENT_COOKIE)?.value !== proofSignature("legacy-intent", session.user.id, session.session.token)) {
    return finish(failure);
  }

  let linked = false;
  try {
    linked = Boolean(await withActiveMailbox(session.user.email, async () => {
      const verifier = await consumeNativeChallenge(session.user.id, session.session.token);
      if (!verifier) return false;
      const { client } = nativeLinkClient(verifier);
      let accessToken: string | undefined;
      let nativeId: string;
      try {
        const { data, error } = await client.auth.exchangeCodeForSession(code);
        accessToken = data.session?.access_token;
        if (error || !accessToken || !data.user?.email_confirmed_at ||
            data.user.email?.toLowerCase() !== session.user.email.toLowerCase()) return false;
        nativeId = data.user.id;
      } finally {
        const closed = await client.auth.signOut({ scope: "local" })
          .then(({ error }) => !error, () => false);
        // The SDK may discard its local session on a failed revocation.
        if (!closed && (!accessToken || (await client.auth.admin.signOut(accessToken, "local")).error)) {
          throw new Error("Temporary native session revocation failed");
        }
      }
      return linkNativeAccount(session.user.id, nativeId);
    }));
  } catch {
    // Both providers and the mapping must agree before account access is granted.
  }
  const response = finish(linked ? authReturnPath(store.get(LEGACY_RETURN_COOKIE)?.value) : failure);
  if (linked) {
    response.cookies.set(LEGACY_INTENT_COOKIE, "", { path: LEGACY_PATH, maxAge: 0 });
    response.cookies.set(LEGACY_RETURN_COOKIE, "", { path: LEGACY_PATH, maxAge: 0 });
  }
  return response;
}
