"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId, useState } from "react";

const NAV_LINKS = [
  { href: "/", label: "Home", match: "/" },
  { href: "/beaches", label: "Beaches", match: "/beaches" },
  { href: "/rankings/surfhero", label: "Rankings", match: "/rankings" },
  { href: "/photographers", label: "Photographers", match: "/photographers" },
] as const;

// HERO-6 owns /sign-in; the link is intentionally present before that route lands.
const SIGN_IN_HREF = "/sign-in";

function linkClass(active: boolean) {
  return [
    "rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900",
    active
      ? "bg-zinc-900 text-zinc-50"
      : "text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900",
  ].join(" ");
}

export function SiteHeader() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const menuId = useId();

  function isActive(href: string) {
    if (href === "/") {
      return pathname === "/";
    }
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  return (
    <header className="border-b border-zinc-200 bg-zinc-50">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Link
          href="/"
          className="flex items-center gap-2 text-zinc-900"
          onClick={() => setOpen(false)}
        >
          <span
            aria-hidden
            className="flex h-8 w-8 items-center justify-center rounded-md bg-zinc-900 text-sm font-bold text-zinc-50"
          >
            B
          </span>
          <span className="text-base font-semibold tracking-tight">
            BeachHero
          </span>
        </Link>

        <nav
          aria-label="Primary"
          className="hidden items-center gap-1 md:flex"
        >
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={linkClass(isActive(link.match))}
              aria-current={isActive(link.match) ? "page" : undefined}
            >
              {link.label}
            </Link>
          ))}
          <Link
            href={SIGN_IN_HREF}
            className="ml-2 rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900"
          >
            Sign in
          </Link>
        </nav>

        <button
          type="button"
          className="inline-flex items-center rounded-md border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 md:hidden"
          aria-expanded={open}
          aria-controls={menuId}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "Close" : "Menu"}
        </button>
      </div>

      <div
        id={menuId}
        hidden={!open}
        className="border-t border-zinc-200 md:hidden"
      >
        <nav aria-label="Mobile primary" className="mx-auto flex max-w-5xl flex-col gap-1 px-4 py-3 sm:px-6">
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={linkClass(isActive(link.match))}
              aria-current={isActive(link.match) ? "page" : undefined}
              onClick={() => setOpen(false)}
            >
              {link.label}
            </Link>
          ))}
          <Link
            href={SIGN_IN_HREF}
            className={linkClass(false)}
            onClick={() => setOpen(false)}
          >
            Sign in
          </Link>
        </nav>
      </div>
    </header>
  );
}
