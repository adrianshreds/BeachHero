/**
 * Public viewer lookup failures. Pure: no auth, backend, storage or delivery imports.
 * Only a temporary lookup failure (backend error or client failure) may be retried.
 * Missing, unpublished, taken-down or malformed media stays permanently unavailable.
 */
export const PUBLIC_MEDIA_LOAD_FAILED_MESSAGE = "Media could not be loaded.";

export function isRetryablePublicMediaFailure(result: { ok: boolean; message?: string }): boolean {
  return !result.ok && result.message === PUBLIC_MEDIA_LOAD_FAILED_MESSAGE;
}
