import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { LanguageSwitch } from "@/components/language-switch";
import { LocaleProvider } from "@/lib/i18n/client";
import { translations } from "@/lib/i18n/messages";
import { getLocale, getTranslations } from "@/lib/i18n/server";
import { loginPath } from "@/lib/auth-links";
import { getViewer } from "@/lib/auth";
import { INSTAGRAM_HANDLE, INSTAGRAM_URL } from "@/lib/contact";
import "./globals.css";
import "./coastal.css";

export async function generateMetadata(): Promise<Metadata> {
  return { title: "BeachHero", description: (await getTranslations())("description") };
}

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [{ user, isModerator }, locale] = await Promise.all([getViewer(), getLocale()]);
  const t = translations(locale);
  return (
    <html lang={locale}>
      <body>
        <LocaleProvider locale={locale}>
          <a className="coastal-skip site-landing-skip" href="#landing-hero">{t("skip")}</a>
          <a className="coastal-skip site-skip" href="#main-content">{t("skip")}</a>
          {/* data-nav picks the header's row widths (globals.css); it depends on who is signed in, never on the language. */}
          <header className="site" data-nav={user ? (isModerator ? "moderator" : "member") : "guest"}>
            <div className="site-brand-row">
              <Link href="/" className="brand">
                {/* eslint-disable-next-line @next/next/no-img-element -- local brand rendition at a fixed size */}
                <img src="/coastal/beachhero-logo.png" width="512" height="84" alt="BeachHero" />
              </Link>
              <LanguageSwitch />
            </div>
            <nav aria-label={t("mainNav")}>
              <Link href="/gallery" className="site-gallery-link">{t("findFootage")}</Link>
              <Link href="/map" prefetch={false}>{t("beachActivity")}</Link>
              {user ? (
                <>
                  <Link href="/upload">{t("publishCapture")}</Link>
                  <Link href="/me">{t("myUploads")}</Link>
                  <Link href="/settings">{t("settings")}</Link>
                  {isModerator ? <Link href="/mod">{t("reports")}</Link> : null}
                  <form action="/auth/signout" method="post">
                    <button type="submit" className="secondary">
                      {t("signOut")}
                    </button>
                  </form>
                </>
              ) : (
                <>
                  {/* Shown on the landing only (landing.css): a guest signs in first and comes back to Upload. */}
                  <Link href={loginPath("/upload")} className="site-landing-publish" prefetch={false}>{t("publish")}</Link>
                  <Link href={loginPath("/gallery")} className="site-sign-in">{t("navSignIn")}</Link>
                </>
              )}
            </nav>
          </header>
          <main id="main-content" tabIndex={-1}>{children}</main>
          <footer className="site-footer">
            {/* eslint-disable-next-line @next/next/no-img-element -- local brand rendition at a fixed size */}
            <img className="site-footer-logo" src="/coastal/beachhero-logo.png" width="512" height="84" alt="BeachHero" />
            <ul className="site-footer-links">
              <li><Link href="/privacy">{t("privacy")}</Link></li>
              <li>
                <a href={INSTAGRAM_URL} target="_blank" rel="noopener noreferrer">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.5" cy="6.5" r=".6" />
                  </svg>
                  <span className="visually-hidden">{t("footerInstagram")} </span>
                  <span>@{INSTAGRAM_HANDLE}</span>
                  <span className="visually-hidden"> {t("profileOpensNewTab")}</span>
                </a>
              </li>
            </ul>
          </footer>
        </LocaleProvider>
      </body>
    </html>
  );
}
