"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { signOutAction } from "@/app/actions/auth";
import { BrandMark } from "@/components/brand-mark";
import type { AppRole } from "@/lib/auth/roles";

const NAV_LINKS = [
  { href: "/", label: "Home", match: "/" },
  { href: "/beaches", label: "Beaches", match: "/beaches" },
  { href: "/rankings/surfhero", label: "Rankings", match: "/rankings" },
  { href: "/photographers", label: "Photographers", match: "/photographers" },
] as const;

const SIGN_IN_HREF = "/sign-in";

export type HeaderAccount = {
  displayName: string;
  roles: AppRole[];
};

type SiteHeaderClientProps = {
  account: HeaderAccount | null;
};

function linkClass(active: boolean) {
  return [
    "inline-flex min-h-11 items-center rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900",
    active
      ? "bg-zinc-900 text-zinc-50"
      : "text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900",
  ].join(" ");
}

function areaLinks(roles: AppRole[]) {
  const links: { href: string; label: string }[] = [];
  if (roles.includes("surfer")) {
    links.push({ href: "/app", label: "Surfer" });
  }
  if (roles.includes("photographer")) {
    links.push({ href: "/studio", label: "Studio" });
  }
  if (roles.includes("moderator")) {
    links.push({ href: "/mod", label: "Moderation" });
  }
  return links;
}

export function SiteHeaderClient({ account }: SiteHeaderClientProps) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const menuId = useId();
  const accountMenuId = useId();
  const accountWrapRef = useRef<HTMLDivElement>(null);

  function isActive(href: string) {
    if (href === "/") {
      return pathname === "/";
    }
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  useEffect(() => {
    if (!accountOpen) return;

    function onPointerDown(event: MouseEvent) {
      if (
        accountWrapRef.current &&
        !accountWrapRef.current.contains(event.target as Node)
      ) {
        setAccountOpen(false);
      }
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setAccountOpen(false);
      }
    }

    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [accountOpen]);

  const areas = account ? areaLinks(account.roles) : [];

  return (
    <header className="border-b border-zinc-200 bg-zinc-50">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Link
          href="/"
          className="flex min-h-11 items-center gap-2 text-zinc-900"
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
              aria-current={isActive(link.match) ? "page" : undefined}
            >
              {link.label}
            </Link>
          ))}
          {account ? (
            <div ref={accountWrapRef} className="relative ml-2">
              <button
                type="button"
                className="inline-flex min-h-11 max-w-[12rem] items-center truncate rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900"
                aria-expanded={accountOpen}
                aria-haspopup="menu"
                aria-controls={accountMenuId}
                onClick={() => setAccountOpen((value) => !value)}
              >
                {account.displayName}
              </button>
              <div
                id={accountMenuId}
                role="menu"
                hidden={!accountOpen}
                className="absolute right-0 z-20 mt-2 min-w-[12rem] border border-zinc-200 bg-white py-1 shadow-sm"
              >
                {areas.map((area) => (
                  <Link
                    key={area.href}
                    role="menuitem"
                    href={area.href}
                    className="block px-3 py-2.5 text-sm text-zinc-800 hover:bg-zinc-100"
                    onClick={() => setAccountOpen(false)}
                  >
                    {area.label}
                  </Link>
                ))}
                <Link
                  role="menuitem"
                  href="/settings/security"
                  className="block px-3 py-2.5 text-sm text-zinc-800 hover:bg-zinc-100"
                  onClick={() => setAccountOpen(false)}
                >
                  Account &amp; security
                </Link>
                <form action={signOutAction}>
                  <button
                    type="submit"
                    role="menuitem"
                    className="block w-full px-3 py-2.5 text-left text-sm text-zinc-800 hover:bg-zinc-100"
                  >
                    Sign out
                  </button>
                </form>
              </div>
            </div>
          ) : (
            <Link
              href={SIGN_IN_HREF}
              className="ml-2 inline-flex min-h-11 items-center rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900"
            >
              Sign in
            </Link>
          )}
        </nav>

        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-md border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 md:hidden"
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
              aria-current={isActive(link.match) ? "page" : undefined}
              onClick={() => setOpen(false)}
            >
              {link.label}
            </Link>
          ))}
          {account ? (
            <>
              <p className="mt-2 px-3 text-xs font-semibold uppercase tracking-wide text-zinc-500">
                {account.displayName}
              </p>
              {areas.map((area) => (
                <Link
                  key={area.href}
                  href={area.href}
                  className={linkClass(isActive(area.href))}
                  onClick={() => setOpen(false)}
                >
                  {area.label}
                </Link>
              ))}
              <Link
                href="/settings/security"
                className={linkClass(isActive("/settings/security"))}
                onClick={() => setOpen(false)}
              >
                Account &amp; security
              </Link>
              <form action={signOutAction}>
                <button
                  type="submit"
                  className={`${linkClass(false)} w-full text-left`}
                >
                  Sign out
                </button>
              </form>
            </>
          ) : (
            <Link
              href={SIGN_IN_HREF}
              className={linkClass(false)}
              onClick={() => setOpen(false)}
            >
              Sign in
            </Link>
          )}
        </nav>
      </div>
    </header>
  );
}
