import "server-only";
import { identityOrigin } from "@/lib/better-auth/config";
import { authSession, currentAccount } from "@/lib/better-auth/viewer";

export const profileResponseHeaders = { "Cache-Control": "private, no-store" };

export async function authorizedProfileSubject(request: Request) {
  if (request.headers.get("origin") !== identityOrigin()) return new Response(null, { headers: profileResponseHeaders, status: 403 });
  const session = await authSession();
  if (!session?.user.emailVerified || !await currentAccount()) return new Response(null, { headers: profileResponseHeaders, status: 401 });
  return session.user.id;
}
