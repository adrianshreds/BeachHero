/* eslint-disable @next/next/no-img-element -- these local assets retain their Figma dimensions */
import { getTranslations } from "@/lib/i18n/server";
import Link from "next/link";
import { LanguageSwitch } from "@/components/language-switch";
import type { ReactNode } from "react";
import { loginPath } from "@/lib/auth-links";

// The guest menu's icons draw in currentColor, so a current tab's icon is ink like its label (the teal "-selected"
// files measured about 1.7:1 on the current tab's tint).
const ICON = { viewBox: "0 0 21 21", fill: "none", stroke: "currentColor", strokeWidth: 1.4875, strokeLinecap: "round",
  strokeLinejoin: "round", "aria-hidden": true, focusable: false } as const;

export async function CoastalShell({ active, guest, returnTo, children }: {
  active: "gallery" | "detail" | "map" | "profile";
  guest: boolean;
  returnTo: string;
  children: ReactNode;
}) {
  const signIn = loginPath(returnTo);
  const t = await getTranslations();
  return (
    <div className="coastal" data-guest={guest || undefined}>
      {guest ? (
        <>
          <a className="coastal-skip" href="#coastal-content">{t("skip")}</a>
          <header className="coastal-header">
            <Link href="/" className="coastal-brand">
              <img src="/coastal/beachhero-logo.png" width="512" height="84" alt="BeachHero" />
            </Link>
            <div className="coastal-header-actions">
              <LanguageSwitch />
              {/* The guest's one Sign in: it returns to this page. */}
              <Link href={signIn} className="coastal-account" aria-label={t("accountSignIn")}>
                <img src="/coastal/account.svg" alt="" />
                <span>{t("navSignIn")}</span>
              </Link>
            </div>
          </header>
          <nav className="coastal-navigation" aria-label={t("mainNav")}>
            <Link href="/">
              <svg {...ICON}><path d="M2.625 8.75 10.5 2.625l7.875 6.125V17.5h-5.25v-6.125h-5.25V17.5h-5.25V8.75Z" /></svg>
              <span>{t("home")}</span>
            </Link>
            <Link href="/gallery" aria-current={active === "gallery" ? "page" : active === "detail" ? "location" : undefined}>
              <svg {...ICON}>
                <path d="M5.25 4.375h10.5a2.625 2.625 0 0 1 2.625 2.625v7.875a2.625 2.625 0 0 1-2.625 2.625H5.25a2.625 2.625 0 0 1-2.625-2.625V7A2.625 2.625 0 0 1 5.25 4.375Z" />
                <circle cx="10.5" cy="10.5" r="3.5" />
              </svg>
              <span>{t("footage")}</span>
            </Link>
            <Link href="/map" aria-current={active === "map" ? "page" : undefined}>
              <svg {...ICON}>
                <path d="M10.5 18.375S4.375 12.9 4.375 8.75a6.125 6.125 0 0 1 12.25 0c0 4.15-6.125 9.625-6.125 9.625Z" />
                <circle cx="10.5" cy="8.75" r="2.1875" />
              </svg>
              <span>{t("beaches")}</span>
            </Link>
            {/* Publish takes the slot of the old second Sign in. A guest signs in first and comes back to Upload. */}
            <Link href={loginPath("/upload")} className="coastal-publish" prefetch={false}>
              <span className="coastal-publish-disc">
                <svg {...ICON} viewBox="0 0 24 24" strokeWidth={1.9}><path d="M12 16V5M7.5 9.5 12 5l4.5 4.5M5 19h14" /></svg>
              </span>
              <span>{t("publish")}</span>
            </Link>
          </nav>
        </>
      ) : null}
      <div className="coastal-content" id={guest ? "coastal-content" : undefined} tabIndex={guest ? -1 : undefined}>{children}</div>
    </div>
  );
}
