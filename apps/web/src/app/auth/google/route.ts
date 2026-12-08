import { NextResponse } from "next/server";
import { appOrigin, authReturnPath, loginPath } from "@/lib/auth-links";
import { googleConfig, googleCookie, newGoogleIntent } from "@/lib/better-auth/google-intent";
import { googleAuthorization } from "@/lib/better-auth/google-provider";

export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  if (request.headers.get("origin") !== appOrigin()) return new Response(null, { status: 403, headers });

  const next = authReturnPath(new URL(request.url).searchParams.get("next"));
  const client = googleConfig();
  if (!client) return new NextResponse(null, { status: 303, headers: { ...headers, Location: loginPath(next, "google") } });

  const intent = await newGoogleIntent(next);
  const response = new NextResponse(null, { status: 303, headers: { ...headers, Location: googleAuthorization(client, intent) } });
  const { name, options } = googleCookie("intent");
  response.cookies.set(name, intent.cookie, options);
  const link = googleCookie("link");
  response.cookies.set(link.name, "", { ...link.options, maxAge: 0 });
  return response;
}
