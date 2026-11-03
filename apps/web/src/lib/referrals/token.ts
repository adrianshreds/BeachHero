import { createHash, randomBytes } from "node:crypto";

/** Opaque invite secret shown once in /invite/[token] URLs and QR codes. */
export function generateReferralToken(): string {
  return randomBytes(24).toString("base64url");
}

/** Persist only the hex SHA-256 of the raw token. */
export function hashReferralToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function isPlausibleReferralToken(rawToken: string): boolean {
  // base64url ~32 chars from 24 bytes; also accept slightly shorter/longer for forward compat
  return /^[A-Za-z0-9_-]{16,64}$/.test(rawToken.trim());
}
