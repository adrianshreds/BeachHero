import { betterAuthRuntime } from "@/lib/better-auth/config";

type Context = { params: Promise<{ path: string[] }> };

async function handle(request: Request, context: Context) {
  const path = (await context.params).path.join("/");
  if ((request.method === "GET" && path === "jwks") ||
      (request.method === "POST" && path === "oauth2/token")) {
    return betterAuthRuntime().auth.handler(request);
  }
  return new Response(null, { status: 404 });
}

export const GET = handle;
export const POST = handle;
