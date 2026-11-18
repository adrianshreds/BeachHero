"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { BrandMark } from "@/components/brand-mark";

const NAV_LINKS = [
  { href: "/", label: "Home", match: "/" },
  { href: "/beaches", label: "Beaches", match: "/beaches" },
  { href: "/photographers", label: "Photographers", match: "/photographers" },
] as const;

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
  const toggleRef = useRef<HTMLButtonElement>(null);

  // Escape closes the open mobile menu and returns focus to its toggle.
  // Scoped to keydowns inside this header; ignores already-handled events.
  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!open || event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    setOpen(false);
    toggleRef.current?.focus();
  }

  // Section highlight: the link's own page and any page nested under it.
  function isActive(href: string) {
    if (href === "/") {
      return pathname === "/";
    }
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  // aria-current="page" only when the link points at the page being viewed,
  // so /beaches/rincon keeps the Beaches highlight without announcing the
  // directory as the current page.
  function isCurrentPage(href: string) {
    return pathname === href;
  }

  return (
    <header
      className="border-b border-zinc-200 bg-zinc-50"
      onKeyDown={handleKeyDown}
    >
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Link
          href="/"
          className="flex items-center gap-2 text-zinc-900"
          onClick={() => setOpen(false)}
        >
          <span aria-hidden className="inline-flex shrink-0">
            <BrandMark size={32} priority />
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
              aria-current={isCurrentPage(link.href) ? "page" : undefined}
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
          ref={toggleRef}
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
        <nav
          aria-label="Mobile primary"
          className="mx-auto flex max-w-5xl flex-col gap-1 px-4 py-3 sm:px-6"
        >
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={linkClass(isActive(link.match))}
              aria-current={isCurrentPage(link.href) ? "page" : undefined}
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
