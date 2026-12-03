import { NextResponse } from "next/server";
import { betterAuthRuntime, identityOrigin } from "@/lib/better-auth/config";
import { SETTINGS_PROOF_COOKIE } from "@/lib/better-auth/settings-proof";

export async function POST(request: Request) {
  if (request.headers.get("origin") !== identityOrigin()) return new NextResponse(null, { status: 403 });
  const { auth } = betterAuthRuntime();
  const signedOut = await auth.api.signOut({ headers: request.headers, asResponse: true });
  if (!signedOut.ok) return new NextResponse(null, { status: 503 });
  const response = new NextResponse(null, { status: 303, headers: { Location: "/", "Cache-Control": "no-store" } });
  response.cookies.delete(SETTINGS_PROOF_COOKIE);
  for (const cookie of signedOut.headers.getSetCookie()) response.headers.append("Set-Cookie", cookie);
  return response;
}
