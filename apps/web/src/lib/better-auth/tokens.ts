import "server-only";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { betterAuthRuntime, DATA_SCOPE, dataAudience, oidcIssuer, READER_SCOPE, READER_ROLE, requiredEnv } from "./config";
import { getPublicSupabaseUrl } from "../supabase/env";
import { loopbackOrigin, pinnedFetch } from "../loopback-policy";

async function verifyIssuerToken(token: string) {
  const { auth } = betterAuthRuntime();
  const keys = await auth.api.getJwks();
  const result = await jwtVerify(token, createLocalJWKSet(keys as JSONWebKeySet), {
    issuer: oidcIssuer(), audience: dataAudience(), algorithms: ["RS256"],
    requiredClaims: ["exp", "iat"],
  });
  return result.payload;
}

async function gatewayCredential(token: string) {
  const service = new URL(requiredEnv("NEXT_PUBLIC_SUPABASE_URL"));
  if (service.protocol === "https:") {
    // This is the only hosted credential format. Registration of the issuer,
    // native-issuer cutover and end-to-end hosted validation gate its use.
    if (!hostedOidcValidated()) throw new Error("Hosted identity gateway has not been validated");
    return token;
  }
  getPublicSupabaseUrl();
  const bridge = loopbackOrigin(requiredEnv("BEACHHERO_TOKEN_BRIDGE_ORIGIN"), "BEACHHERO_TOKEN_BRIDGE_ORIGIN");
  if (new URL(bridge).hostname !== "127.0.0.1" || !new URL(bridge).port) {
    throw new Error("Use the private loopback token bridge");
  }
  const response = await pinnedFetch(bridge)(`${bridge}/exchange`, {
    method: "POST",
    headers: { Authorization: `Bearer ${requiredEnv("BEACHHERO_TOKEN_BRIDGE_KEY")}` },
    body: token, signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error("The private token exchange failed");
  return response.text();
}

// Deliberately no runtime override for a prototype that has never passed the
// hosted provider's asymmetric trust and legacy issuer acceptance checks.
function hostedOidcValidated(): boolean {
  return false;
}

type StorageScope = { upload_path: string } | { publication_source: string } | { rendition_path: string };

export async function photographerGatewayToken(accountId: string, storageScope?: StorageScope) {
  const { auth } = betterAuthRuntime();
  const { token } = await auth.api.signJWT({
    body: { payload: { sub: accountId, role: "authenticated", scope: DATA_SCOPE, ...storageScope, iat: Math.floor(Date.now() / 1000) } },
  });
  const claims = await verifyIssuerToken(token);
  if (claims.sub !== accountId || claims.role !== "authenticated" || claims.scope !== DATA_SCOPE ||
      Object.entries(storageScope ?? {}).some(([key, path]) => claims[key] !== path)) {
    throw new Error("Invalid photographer token");
  }
  return gatewayCredential(token);
}

export async function readerGatewaySession() {
  const config = betterAuthRuntime();
  const clientId = requiredEnv("BEACHHERO_READER_CLIENT_ID");
  const result = await config.auth.api.oauth2Token({
    headers: new Headers({ "Content-Type": "application/x-www-form-urlencoded" }),
    body: { grant_type: "client_credentials", client_id: clientId,
      client_secret: requiredEnv("BEACHHERO_READER_CLIENT_SECRET"), scope: READER_SCOPE, resource: dataAudience() },
  });
  const claims = await verifyIssuerToken(result.access_token);
  if (claims.role !== READER_ROLE || claims.client_id !== clientId || claims.scope !== READER_SCOPE) {
    return null;
  }
  return { token: await gatewayCredential(result.access_token), claims };
}
