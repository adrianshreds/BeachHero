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
  if (roles.includes("photographer")) {
    return "/studio";
  }
  return "/onboarding/role";
}

export function canAccessPath(pathname: string, roles: AppRole[]): boolean {
  if (pathname.startsWith("/mod")) {
    return roles.includes("moderator");
  }
  if (pathname.startsWith("/studio")) {
    return roles.includes("photographer") || roles.includes("moderator");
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
 * Anonymous users are sent to sign-in; wrong-role / unconfirmed adults to onboarding.
 */
export function resolveProtectedAccess(input: {
  pathname: string;
  hasUser: boolean;
  roles: AppRole[];
  /** Pilot 18+ confirmation. Defaults true for unit tests that omit it. */
  adultConfirmed?: boolean;
}): ProtectedAccessDecision {
  const { pathname, hasUser, roles } = input;
  const adultConfirmed = input.adultConfirmed !== false;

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

  if (roles.length === 0 || !adultConfirmed) {
    return { type: "redirect", pathname: "/onboarding/role" };
  }

  if (!canAccessPath(pathname, roles)) {
    return {
      type: "redirect",
      pathname: "/onboarding/role",
      search: { error: "wrong-role" },
    };
  }

  return { type: "allow" };
}

