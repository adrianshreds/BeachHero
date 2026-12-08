import "server-only";
import { randomBytes } from "node:crypto";
import { EncryptJWT, jwtDecrypt } from "jose";
import { appOrigin, authReturnPath } from "../auth-links";
import { proofSignature } from "./config";

export const GOOGLE_CALLBACK_PATH = "/auth/callback/google";
const intentSeconds = 10 * 60;

export function googleConfig() {
  const clientId = process.env.BEACHHERO_GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.BEACHHERO_GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, redirectUri: new URL(GOOGLE_CALLBACK_PATH, appOrigin()).href };
}

export function googleCookie(kind: "intent" | "link") {
  const secure = appOrigin().startsWith("https:");
  return {
    name: `${secure ? "__Host-" : ""}bh-google-${kind}`,
    options: { httpOnly: true, secure, sameSite: "lax" as const, path: "/", maxAge: intentSeconds },
  };
}

const intentKey = (kind: "intent" | "link") =>
  Buffer.from(proofSignature("google-cookie", kind), "base64url");

function seal(kind: "intent" | "link", value: Record<string, string>) {
  return new EncryptJWT(value).setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setExpirationTime(Math.floor(Date.now() / 1000) + intentSeconds).encrypt(intentKey(kind));
}

async function open(kind: "intent" | "link", value: string | undefined) {
  if (!value || value.length > 4096) return null;
  try {
    const { payload } = await jwtDecrypt(value, intentKey(kind), {
      keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"], requiredClaims: ["exp"],
    });
    return payload;
  } catch {
    return null;
  }
}

function oauthSecrets(seed: string) {
  return {
    state: proofSignature("google-oauth-state", seed),
    nonce: proofSignature("google-oauth-nonce", seed),
    verifier: proofSignature("google-oauth-verifier", seed),
  };
}

export async function newGoogleIntent(next: string) {
  const seed = randomBytes(32).toString("base64url");
  return { ...oauthSecrets(seed), cookie: await seal("intent", { seed, next }) };
}

export async function readGoogleIntent(value: string | undefined) {
  const payload = await open("intent", value);
  if (typeof payload?.seed !== "string") return null;
  return { ...oauthSecrets(payload.seed), next: authReturnPath(payload.next) };
}

export type GoogleIdentity = { subject: string; email: string };
export const sealGoogleLink = (identity: GoogleIdentity) => seal("link", identity);

export async function readGoogleLink(value: string | undefined): Promise<GoogleIdentity | null> {
  if (!value || !googleConfig()) return null;
  const payload = await open("link", value);
  return typeof payload?.subject === "string" && typeof payload.email === "string"
    ? { subject: payload.subject, email: payload.email } : null;
}
