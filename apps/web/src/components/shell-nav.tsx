"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export type ShellNavItem = {
  href: string;
  label: string;
  /** Match only the exact path (for section home links). */
  exact?: boolean;
};

type ShellNavProps = {
  label: string;
  items: readonly ShellNavItem[];
};

function linkClass(active: boolean) {
  return [
    "inline-flex min-h-11 items-center whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium transition-colors",
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900",
    active
      ? "bg-zinc-900 text-zinc-50"
      : "text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900",
  ].join(" ");
}

/**
 * Section navigation shared by /app and /studio.
 * Horizontal scroll on narrow screens; links remain real, tabbable anchors.
 */
export function ShellNav({ label, items }: ShellNavProps) {
  const pathname = usePathname();

  return (
    <nav aria-label={label} className="border-b border-zinc-200 bg-white">
      <ul className="mx-auto flex max-w-5xl gap-1 overflow-x-auto px-4 py-2 sm:px-6">
        {items.map((item) => {
          const active = item.exact
            ? pathname === item.href
            : pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <li key={item.href} className="shrink-0">
              <Link
                href={item.href}
                className={linkClass(active)}
                aria-current={active ? "page" : undefined}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
