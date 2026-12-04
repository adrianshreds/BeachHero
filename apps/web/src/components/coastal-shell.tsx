/* eslint-disable @next/next/no-img-element -- these local assets retain their Figma dimensions */
import Link from "next/link";
import type { ReactNode } from "react";
import { loginPath } from "@/lib/auth-links";

export function CoastalShell({ active, guest, returnTo, children }: {
  active: "gallery" | "detail" | "map";
  guest: boolean;
  returnTo: string;
  children: ReactNode;
}) {
  const signIn = loginPath(returnTo);
  return (
    <div className="coastal" data-guest={guest || undefined}>
      {guest ? (
        <>
          <a className="coastal-skip" href="#coastal-content">Skip to content</a>
          <header className="coastal-header">
            <Link href="/" className="coastal-brand">
              <img src="/coastal/beachhero-logo.png" width="512" height="84" alt="BeachHero" />
            </Link>
            <Link href={signIn} className="coastal-account" aria-label="BeachHero account sign in">
              <img src="/coastal/account.svg" alt="" />
              <span>Account</span>
            </Link>
          </header>
          <nav className="coastal-navigation" aria-label="Main">
            <Link href="/">
              <img src="/coastal/home.svg" alt="" />
              <span>Home</span>
            </Link>
            <Link href="/gallery" aria-current={active === "gallery" ? "page" : active === "detail" ? "location" : undefined}>
              <img src={active === "map" ? "/coastal/footage.svg" : "/coastal/footage-selected.svg"} alt="" />
              <span>Footage</span>
            </Link>
            <Link href="/map" aria-current={active === "map" ? "page" : undefined}>
              <img src={active === "map" ? "/coastal/map-selected.svg" : "/coastal/map.svg"} alt="" />
              <span>Beaches</span>
            </Link>
            <Link href={signIn}>
              <img src="/coastal/profile.svg" alt="" />
              <span>Sign in</span>
            </Link>
          </nav>
        </>
      ) : null}
      <div className="coastal-content" id={guest ? "coastal-content" : undefined} tabIndex={guest ? -1 : undefined}>{children}</div>
    </div>
  );
}
