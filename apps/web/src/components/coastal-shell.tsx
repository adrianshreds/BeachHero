/* eslint-disable @next/next/no-img-element -- these local assets retain their Figma dimensions */
import Link from "next/link";
import type { ReactNode } from "react";

export function CoastalShell({ active, guest, children }: {
  active: "home" | "gallery" | "detail";
  guest: boolean;
  children: ReactNode;
}) {
  return (
    <div className="coastal" data-guest={guest || undefined}>
      {guest ? (
        <>
          <a className="coastal-skip" href="#coastal-content">Skip to content</a>
          <header className="coastal-header">
            <Link href="/" className="coastal-brand">
              <img src="/coastal/beachhero-coastal.png" width="464" height="77" alt="BeachHero" />
            </Link>
            <Link href="/login" className="coastal-account" aria-label="Photographer account sign in">
              <img src="/coastal/account.svg" alt="" />
              <span>Account</span>
            </Link>
          </header>
          <nav className="coastal-navigation" aria-label="Main">
            <Link href="/" aria-current={active === "home" ? "page" : undefined}>
              <img src={active === "home" ? "/coastal/home-selected.svg" : "/coastal/home.svg"} alt="" />
              <span>Home</span>
            </Link>
            <Link href="/gallery" aria-current={active === "home" ? undefined : active === "gallery" ? "page" : "location"}>
              <img src={active === "home" ? "/coastal/footage.svg" : "/coastal/footage-selected.svg"} alt="" />
              <span>Footage</span>
            </Link>
            <Link href="/login" aria-label="Photographer sign in">
              <img src="/coastal/profile.svg" alt="" />
              <span className="coastal-profile-short">Sign in</span>
              <span className="coastal-profile-long">Photographer sign in</span>
            </Link>
          </nav>
        </>
      ) : null}
      <div className="coastal-content" id={guest ? "coastal-content" : undefined} tabIndex={guest ? -1 : undefined}>{children}</div>
    </div>
  );
}
