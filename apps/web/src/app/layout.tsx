import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { SiteNav } from "@/components/site-nav";
import { LocaleProvider } from "@/lib/i18n/client";
import { translations } from "@/lib/i18n/messages";
import { getLocale, getTranslations } from "@/lib/i18n/server";
import { getViewer } from "@/lib/auth";
import { INSTAGRAM_HANDLE, INSTAGRAM_URL } from "@/lib/contact";
import { viewerTag } from "@/lib/profile/own-avatar-headers";
import "./globals.css";
import "./coastal.css";
import "./site-nav.css";

export async function generateMetadata(): Promise<Metadata> {
  return { title: "BeachHero", description: (await getTranslations())("description") };
}

// viewportFit "cover" lets the phone bar sit over the home indicator area; site-nav.css adds the safe-area insets.
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [{ user, isModerator, avatar }, locale] = await Promise.all([getViewer({ avatar: true }), getLocale()]);
  const t = translations(locale);
  // Deterministic: the same viewer and photo serialize to the same page, so private 404s stay identical. The browser
  // tells renders apart by this object's identity (each server render arrives as a new object; see site-nav.tsx).
  const account = { avatar, viewer: user ? viewerTag(user.id) : null };
  return (
    <html lang={locale}>
      <body>
        <LocaleProvider locale={locale}>
          <SiteNav role={user ? (isModerator ? "moderator" : "member") : "guest"} account={account} />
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
