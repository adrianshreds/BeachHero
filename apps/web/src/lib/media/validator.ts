import { createHash } from "node:crypto";

/**
 * A strong, opaque validator for one validated rendition, for ETag and If-Range.
 * It is a digest of the rendition's delivery key, stored revision and length, so
 * it changes whenever the validated object does and reveals neither the revision,
 * the object path nor any owner. It is stable across requests and app instances.
 */
export function renditionValidator(key: string, revision: string, length: number): string {
  const digest = createHash("sha256").update(`beachhero-rendition:v1\n${key}\n${revision}\n${length}`).digest("base64url");
  return `"${digest.slice(0, 32)}"`;
}
