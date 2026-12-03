import { oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { betterAuthRuntime } from "@/lib/better-auth/config";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return oauthProviderOpenIdConfigMetadata(betterAuthRuntime().auth)(request);
}
