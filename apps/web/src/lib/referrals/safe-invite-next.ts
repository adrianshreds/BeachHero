/**
 * Exact onboarding paths allowed after invite-cookie cleanup.
 * Do not accept arbitrary relative paths — prevents open redirects via
 * `/\evil`, `//evil`, and other WHATWG URL authority tricks.
 */
export const INVITE_CLEAR_ALLOWED_NEXT = [
  "/onboarding/find-footage",
  "/onboarding/find-footage/beach",
  "/onboarding/find-footage/when",
  "/onboarding/find-footage/confirm",
] as const;

const DEFAULT_NEXT = "/onboarding/find-footage";

export function safeInviteClearPath(next: string | null | undefined): string {
  if (!next) return DEFAULT_NEXT;
  if ((INVITE_CLEAR_ALLOWED_NEXT as readonly string[]).includes(next)) {
    return next;
  }
  return DEFAULT_NEXT;
}

/** Resolve a same-origin redirect URL for `/api/invite/clear`. */
export function safeInviteClearDestination(
  next: string | null | undefined,
  origin: string,
): URL {
  const path = safeInviteClearPath(next);
  const destination = new URL(path, origin);
  if (destination.origin !== new URL(origin).origin) {
    return new URL(DEFAULT_NEXT, origin);
  }
  if (
    !(INVITE_CLEAR_ALLOWED_NEXT as readonly string[]).includes(
      destination.pathname,
    )
  ) {
    return new URL(DEFAULT_NEXT, origin);
  }
  return destination;
}
