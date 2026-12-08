// Installed only by google-sign-in.browser.mts. An isolated signer and token response
// stand in for Google so the app still runs the real exchange and signature checks.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

const issuer = "https://accounts.google.com";
const clientId = "beachhero-test.apps.googleusercontent.com";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const signingKey = { ...await exportJWK(publicKey), kid: "test-google-key", alg: "RS256", use: "sig" };
const realFetch = globalThis.fetch;
const used = new Set();

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.href === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [signingKey] });
  if (url.href !== "https://oauth2.googleapis.com/token") return realFetch(input, init);
  const form = init.body;
  assert.equal(init.method, "POST");
  assert.equal(form.get("client_id"), clientId);
  assert.equal(form.get("client_secret"), "isolated-test-secret");
  assert.equal(form.get("redirect_uri"), `${process.env.APP_ORIGIN}/auth/callback/google`);
  assert.equal(form.get("grant_type"), "authorization_code");
  const code = form.get("code");
  const fixture = JSON.parse(Buffer.from(code, "base64url").toString());
  const challenge = createHash("sha256").update(form.get("code_verifier")).digest("base64url");
  assert.equal(challenge, fixture.challenge);
  if (used.has(code)) return Response.json({ error: "invalid_grant" }, { status: 400 });
  used.add(code);
  const token = await new SignJWT({ email: fixture.email, email_verified: fixture.verified ?? true, nonce: fixture.nonce, hd: fixture.hd })
    .setProtectedHeader({ alg: "RS256", kid: signingKey.kid })
    .setIssuer(issuer).setAudience(fixture.audience ?? clientId).setSubject(fixture.subject)
    .setIssuedAt().setExpirationTime("5m").sign(privateKey);
  return Response.json({ id_token: token, access_token: "discarded-test-token" });
};
