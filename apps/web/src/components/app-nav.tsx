import { ShellNav, type ShellNavItem } from "@/components/shell-nav";

export const APP_NAV_ITEMS: readonly ShellNavItem[] = [
  { href: "/app", label: "Home", exact: true },
  { href: "/app/footage", label: "Your Footage" },
  // HERO-45: every signed-in account can upload/manage its own media.
  { href: "/studio", label: "Studio" },
];

/** Surfer shell navigation (`/app/*`). */
export function AppNav() {
  return <ShellNav label="Surfer app" items={APP_NAV_ITEMS} />;
}
