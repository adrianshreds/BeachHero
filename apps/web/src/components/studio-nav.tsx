import { ShellNav, type ShellNavItem } from "@/components/shell-nav";

export const STUDIO_NAV_ITEMS: readonly ShellNavItem[] = [
  { href: "/studio", label: "Dashboard", exact: true },
  { href: "/studio/upload", label: "Upload" },
  { href: "/studio/upload/bulk", label: "Bulk" },
  { href: "/studio/drops", label: "Drops" },
  { href: "/studio/media", label: "Media" },
];

/** Account Studio navigation (`/studio/*`). */
export function StudioNav() {
  return <ShellNav label="Studio" items={STUDIO_NAV_ITEMS} />;
}
