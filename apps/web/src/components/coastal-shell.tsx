/* eslint-disable @next/next/no-img-element -- these local assets retain their Figma dimensions */
import { getTranslations } from "@/lib/i18n/server";
import Link from "next/link";
import { LanguageSwitch } from "@/components/language-switch";
import type { ReactNode } from "react";
import { loginPath } from "@/lib/auth-links";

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
              <Link href={signIn} className="coastal-account" aria-label={t("accountSignIn")}>
                <img src="/coastal/account.svg" alt="" />
                <span>{t("account")}</span>
              </Link>
            </div>
          </header>
          <nav className="coastal-navigation" aria-label={t("mainNav")}>
            <Link href="/">
              <img src="/coastal/home.svg" alt="" />
              <span>{t("home")}</span>
            </Link>
            <Link href="/gallery" aria-current={active === "gallery" ? "page" : active === "detail" ? "location" : undefined}>
              <img src={active === "map" || active === "profile" ? "/coastal/footage.svg" : "/coastal/footage-selected.svg"} alt="" />
              <span>{t("footage")}</span>
            </Link>
            <Link href="/map" aria-current={active === "map" ? "page" : undefined}>
              <img src={active === "map" ? "/coastal/map-selected.svg" : "/coastal/map.svg"} alt="" />
              <span>{t("beaches")}</span>
            </Link>
            <Link href={signIn}>
              <img src="/coastal/profile.svg" alt="" />
              <span>{t("navSignIn")}</span>
            </Link>
          </nav>
        </>
      ) : null}
      <div className="coastal-content" id={guest ? "coastal-content" : undefined} tabIndex={guest ? -1 : undefined}>{children}</div>
    </div>
  );
}
