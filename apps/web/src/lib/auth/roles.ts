export type AppRole = "surfer" | "photographer" | "moderator";

export function isAppRole(value: string): value is AppRole {
  return value === "surfer" || value === "photographer" || value === "moderator";
}

export function homePathForRoles(roles: AppRole[]): string {
  if (roles.includes("moderator") && roles.length === 1) {
    return "/mod";
  }
  if (roles.includes("photographer") && !roles.includes("surfer")) {
    return "/studio";
  }
  if (roles.includes("surfer")) {
    return "/app";
  }
  // HERO-45 single normal account: a signed-in account with no chosen role
  // lands on its own-media studio instead of being forced to pick a role.
  return "/studio";
}

/**
 * Any signed-in account; no surfer/photographer choice. Anonymous Supabase
 * sessions are refused at the DB by public.can_manage_own_media().
 */
export const SIGNED_IN_ACCOUNT = "signed-in-account" as const;

export type AccessRequirement = readonly AppRole[] | typeof SIGNED_IN_ACCOUNT;

export function satisfiesRequirement(
  requirement: AccessRequirement,
  roles: readonly AppRole[],
): boolean {
  if (requirement === SIGNED_IN_ACCOUNT) {
    return true;
  }
  return requirement.some((role) => roles.includes(role));
}

/**
 * Referral sharing belongs to optional private discovery and stays on the
 * existing photographer/moderator roles (isolated product choice, HERO-45).
 */
function isReferralSharePath(pathname: string): boolean {
  return /^\/studio\/drops\/[^/]+\/share(?:\/|$)/.test(pathname);
}

export function canAccessPath(pathname: string, roles: AppRole[]): boolean {
  if (pathname.startsWith("/mod")) {
    return roles.includes("moderator");
  }
  if (pathname.startsWith("/studio")) {
    if (isReferralSharePath(pathname)) {
      return roles.includes("photographer") || roles.includes("moderator");
    }
    // Own-media upload/management: any signed-in account (ownership is
    // enforced by RLS on photographer_id / storage folder).
    return true;
  }
  if (pathname.startsWith("/app")) {
    return roles.includes("surfer") || roles.includes("moderator");
  }
  return true;
}

const PROTECTED_PREFIXES = [
  "/app",
  "/studio",
  "/mod",
  "/onboarding",
  "/settings",
] as const;

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function isRoleGatedPath(pathname: string): boolean {
  return (
    pathname === "/app" ||
    pathname.startsWith("/app/") ||
    pathname === "/studio" ||
    pathname.startsWith("/studio/") ||
    pathname === "/mod" ||
    pathname.startsWith("/mod/")
  );
}

export type ProtectedAccessDecision =
  | { type: "allow" }
  | { type: "redirect"; pathname: string; search?: Record<string, string> };

/**
 * Pure route-access decision for middleware / tests.
 * Anonymous users are sent to sign-in; wrong-role sessions to onboarding.
 */
export function resolveProtectedAccess(input: {
  pathname: string;
  hasUser: boolean;
  roles: AppRole[];
}): ProtectedAccessDecision {
  const { pathname, hasUser, roles } = input;

  if (!isProtectedPath(pathname)) {
    return { type: "allow" };
  }

  if (!hasUser) {
    return {
      type: "redirect",
      pathname: "/sign-in",
      search: { next: pathname },
    };
  }

  if (!isRoleGatedPath(pathname)) {
    return { type: "allow" };
  }

  if (canAccessPath(pathname, roles)) {
    return { type: "allow" };
  }

  if (roles.length === 0) {
    return { type: "redirect", pathname: "/onboarding/role" };
  }

  return {
    type: "redirect",
    pathname: "/onboarding/role",
    search: { error: "wrong-role" },
  };
}

