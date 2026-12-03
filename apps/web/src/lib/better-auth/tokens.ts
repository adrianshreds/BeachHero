import "server-only";
import { createLocalJWKSet, jwtVerify, SignJWT, type JSONWebKeySet, type JWTPayload } from "jose";
import { betterAuthRuntime, DATA_SCOPE, dataAudience, identityOrigin, READER_SCOPE, READER_ROLE, requiredEnv } from "./config";
import { getPublicSupabaseUrl } from "../supabase/env";

async function verifyIssuerToken(token: string) {
  const { auth } = betterAuthRuntime();
  const keys = await auth.api.getJwks();
  const result = await jwtVerify(token, createLocalJWKSet(keys as JSONWebKeySet), {
    issuer: identityOrigin(), audience: dataAudience(), algorithms: ["RS256"],
    requiredClaims: ["exp", "iat"],
  });
  return result.payload;
}

// The CLI cannot register Custom OIDC. Only the disposable local gateway
// gets a legacy-compatible signature, after the real OIDC signature checks.
async function loopbackGatewayToken(claims: JWTPayload) {
  const url = new URL(getPublicSupabaseUrl());
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port ||
      url.pathname !== "/" || url.username || url.password || url.search || url.hash) {
    throw new Error("The prototype JWT adapter requires an isolated loopback Supabase API");
  }
  const secret = new TextEncoder().encode(requiredEnv("BEACHHERO_LOCAL_JWT_SECRET"));
  return new SignJWT(claims).setProtectedHeader({ alg: "HS256", typ: "JWT" }).sign(secret);
}

export async function photographerGatewayToken(accountId: string) {
  const { auth } = betterAuthRuntime();
  const { token } = await auth.api.signJWT({
    body: { payload: { sub: accountId, role: "authenticated", scope: DATA_SCOPE, iat: Math.floor(Date.now() / 1000) } },
  });
  const claims = await verifyIssuerToken(token);
  if (claims.sub !== accountId || claims.role !== "authenticated" || claims.scope !== DATA_SCOPE) {
    throw new Error("Invalid photographer token");
  }
  return loopbackGatewayToken(claims);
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
  return { token: await loopbackGatewayToken(claims), claims };
}
