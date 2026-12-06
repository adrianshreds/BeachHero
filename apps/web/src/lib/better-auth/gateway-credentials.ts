import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { betterAuthRuntime, DATA_SCOPE, dataAudience, IDENTITY_REALM, oidcIssuer, requiredEnv } from "./config.ts";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "../supabase/env.ts";
import { supabaseFetch } from "../supabase/fetch.ts";
import { hostedRuntime } from "../runtime-policy.ts";
import { loopbackOrigin, pinnedFetch } from "../loopback-policy.ts";

export async function verifyIssuerToken(token: string) {
  const { auth } = betterAuthRuntime();
  const keys = await auth.api.getJwks();
  const result = await jwtVerify(token, createLocalJWKSet(keys as JSONWebKeySet), {
    issuer: oidcIssuer(), audience: dataAudience(), algorithms: ["RS256"],
    requiredClaims: ["exp", "iat"],
  });
  return result.payload;
}

export async function gatewayCredential(token: string) {
  const origin = getPublicSupabaseUrl();
  if (hostedRuntime()) {
    // A locally valid signature does not prove that the gateway accepted
    // the token or that its database bound the claimed actor to this project.
    const response = await supabaseFetch(origin)("/rest/v1/rpc/hosted_credential_ready", {
      method: "POST",
      headers: { apikey: getPublicSupabaseKey(), Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: "{}", signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Hosted identity gateway did not accept the credential");
    }
    if (await response.json() !== true) throw new Error("Hosted identity gateway did not bind the credential");
    return token;
  }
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

type StorageScope = { upload_path: string } | { publication_source: string } | { rendition_path: string };

export async function photographerGatewayToken(accountId: string, storageScope?: StorageScope) {
  const { auth, pool } = betterAuthRuntime();
  let binding: { bh_subject?: string } = {};
  if (hostedRuntime()) {
    const { rows: [identity] } = await pool.query<{ subject: string }>(
      "select beachhero_private.hosted_active_subject($1, $2) as subject", [IDENTITY_REALM, accountId],
    );
    if (!identity?.subject) throw new Error("No active verified hosted identity");
    binding = { bh_subject: identity.subject };
  }
  const { token } = await auth.api.signJWT({
    body: { payload: { sub: accountId, role: "authenticated", scope: DATA_SCOPE, ...binding, ...storageScope,
      iat: Math.floor(Date.now() / 1000) } },
  });
  const claims = await verifyIssuerToken(token);
  if (claims.sub !== accountId || claims.role !== "authenticated" || claims.scope !== DATA_SCOPE ||
      claims.bh_subject !== binding.bh_subject ||
      Object.entries(storageScope ?? {}).some(([key, path]) => claims[key] !== path)) {
    throw new Error("Invalid photographer token");
  }
  return gatewayCredential(token);
}
