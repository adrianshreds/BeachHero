import "server-only";
import { createHash } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { googleConfig, GoogleIdentity } from "./google-intent";

type Client = NonNullable<ReturnType<typeof googleConfig>>;
const keys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"), { timeoutDuration: 5_000 });

export function googleAuthorization(client: Client, intent: { state: string; nonce: string; verifier: string }) {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: client.clientId, redirect_uri: client.redirectUri, response_type: "code", scope: "openid email",
    state: intent.state, nonce: intent.nonce, code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(intent.verifier).digest("base64url"), prompt: "select_account",
  }).toString();
  return url.href;
}

export async function verifyGoogleCode(client: Client, code: string, intent: { nonce: string; verifier: string }) {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      code, code_verifier: intent.verifier, client_id: client.clientId, client_secret: client.clientSecret,
      redirect_uri: client.redirectUri, grant_type: "authorization_code",
    }),
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) return null;
  const tokens = await response.json();
  if (typeof tokens?.id_token !== "string" || tokens.id_token.length > 8192) return null;

  const { payload } = await jwtVerify(tokens.id_token, keys, {
    issuer: ["https://accounts.google.com", "accounts.google.com"], audience: client.clientId,
    algorithms: ["RS256"], requiredClaims: ["exp", "iat", "sub", "nonce"], maxTokenAge: "10 min", clockTolerance: 15,
  });
  if (payload.nonce !== intent.nonce || (payload.azp !== undefined && payload.azp !== client.clientId) ||
      (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== client.clientId)) return null;
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
  const subject = payload.sub;
  if (!subject || !/^[\x21-\x7e]{1,255}$/.test(subject) || payload.email_verified !== true ||
      email.length > 254 || !/^[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)) return null;

  // Google is the mailbox authority for Gmail and Workspace. For third-party addresses,
  // its verification may be stale, so BeachHero asks for its own email proof before linking.
  const authoritative = email.endsWith("@gmail.com") || (typeof payload.hd === "string" && payload.hd.length > 0);
  return { identity: { subject, email } satisfies GoogleIdentity, authoritative };
}
