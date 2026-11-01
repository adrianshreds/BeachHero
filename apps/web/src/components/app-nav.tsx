import { ShellNav, type ShellNavItem } from "@/components/shell-nav";

export const APP_NAV_ITEMS: readonly ShellNavItem[] = [
  { href: "/app", label: "Home", exact: true },
  { href: "/app/sessions", label: "Sessions" },
  { href: "/app/footage", label: "Your Footage" },
  { href: "/app/claims", label: "Claims" },
];

/** Surfer shell navigation (`/app/*`). */
export function AppNav() {
  return <ShellNav label="Surfer app" items={APP_NAV_ITEMS} />;
}
