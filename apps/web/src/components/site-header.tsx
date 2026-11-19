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

/**
 * Signed-in header state, supplied per request by the server wrapper
 * (SiteHeaderSession). `null`/absent means a guest: only "Sign in" is shown.
 * Links are already filtered to destinations this account may open.
 */
export type SiteHeaderAccount = {
  links: readonly { href: string; label: string }[];
  signOutAction: () => void | Promise<void>;
};

const SIGN_OUT_CLASS =
  "rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900";

function linkClass(active: boolean) {
  return [
    "rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900",
    active
      ? "bg-zinc-900 text-zinc-50"
      : "text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900",
  ].join(" ");
}

export function SiteHeader({
  account = null,
}: { account?: SiteHeaderAccount | null } = {}) {
  const pathname = usePathname();
  // Signed-in headers carry more links, so the inline nav waits for lg.
  const signedIn = account !== null;
  const desktopNavClass = signedIn
    ? "hidden items-center gap-1 lg:flex"
    : "hidden items-center gap-1 md:flex";
  const toggleClass = [
    "inline-flex items-center rounded-md border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800",
    signedIn ? "lg:hidden" : "md:hidden",
  ].join(" ");
  const mobileMenuClass = signedIn
    ? "border-t border-zinc-200 lg:hidden"
    : "border-t border-zinc-200 md:hidden";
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

  function isActive(href: string) {
    if (href === "/") {
      return pathname === "/";
    }
    return pathname === href || pathname.startsWith(`${href}/`);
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

        <nav aria-label="Primary" className={desktopNavClass}>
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
            <>
              {account.links.map((link, index) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className={[
                    linkClass(isActive(link.href)),
                    index === 0 ? "ml-2" : "",
                  ].join(" ")}
                  aria-current={pathname === link.href ? "page" : undefined}
                >
                  {link.label}
                </Link>
              ))}
              <form action={account.signOutAction} className="ml-2">
                <button type="submit" className={SIGN_OUT_CLASS}>
                  Sign out
                </button>
              </form>
            </>
          ) : (
            <Link
              href={SIGN_IN_HREF}
              className="ml-2 rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900"
            >
              Sign in
            </Link>
          )}
        </nav>

        <button
          ref={toggleRef}
          type="button"
          className={toggleClass}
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
        className={mobileMenuClass}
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
              {account.links.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className={linkClass(isActive(link.href))}
                  aria-current={pathname === link.href ? "page" : undefined}
                  onClick={() => setOpen(false)}
                >
                  {link.label}
                </Link>
              ))}
              <form
                action={account.signOutAction}
                onSubmit={() => setOpen(false)}
              >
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
