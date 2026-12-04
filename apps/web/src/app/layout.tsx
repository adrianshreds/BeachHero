import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { loginPath } from "@/lib/auth-links";
import { getViewer } from "@/lib/auth";
import "./globals.css";
import "./coastal.css";

export const metadata: Metadata = {
  title: "BeachHero",
  description: "Surf photos and clips by beach and date.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const { user, isModerator } = await getViewer();
  return (
    <html lang="en">
      <body>
        <a className="coastal-skip site-landing-skip" href="#landing-hero">Skip to content</a>
        <header className="site">
          <Link href="/" className="brand">
            {/* eslint-disable-next-line @next/next/no-img-element -- local brand rendition at a fixed size */}
            <img src="/coastal/beachhero-logo.png" width="512" height="84" alt="BeachHero" />
          </Link>
          <nav aria-label="Main">
            <Link href="/gallery" className="site-gallery-link">Find footage</Link>
            <Link href="/map" prefetch={false}>Beach activity</Link>
            {user ? (
              <>
                <Link href="/upload">Publish a capture</Link>
                <Link href="/me">My uploads</Link>
                <Link href="/settings">Settings</Link>
                {isModerator ? <Link href="/mod">Reports</Link> : null}
                <form action="/auth/signout" method="post">
                  <button type="submit" className="secondary">
                    Sign out
                  </button>
                </form>
              </>
            ) : (
              <>
                <Link href="/upload" className="site-landing-publish" prefetch={false}>Publish a capture</Link>
                <Link href={loginPath("/gallery")}>Sign in</Link>
              </>
            )}
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
