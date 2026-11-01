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
