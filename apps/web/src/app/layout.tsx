import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Suspense } from "react";
import { OfflineNotice } from "@/components/offline-notice";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import "./globals.css";


const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: "BeachHero",
    template: "%s · BeachHero",
  },
  description:
    "Connect surfers and photographers with manual surf logging, moderated galleries, and privacy-first media discovery.",
  icons: {
    icon: [{ url: "/brand/beachhero-b.png", type: "image/png" }],
    apple: [{ url: "/brand/beachhero-b.png", type: "image/png" }],
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col bg-zinc-50 text-zinc-900">
        <Suspense fallback={<header className="border-b border-zinc-200 bg-zinc-50 h-14" />}>
          <SiteHeader />
        </Suspense>
        <OfflineNotice />
        <div className="flex flex-1 flex-col">{children}</div>

        <SiteFooter />
      </body>
    </html>
  );
}
