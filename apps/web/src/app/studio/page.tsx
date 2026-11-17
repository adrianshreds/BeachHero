import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { primaryButtonClass } from "@/components/ui-links";

export const metadata: Metadata = { title: "Studio" };

const SECTIONS = [
  {
    href: "/studio/upload",
    title: "Upload",
    body: "Add a private photo or video with a required beach and capture date; exact time is optional.",
  },
  {
    href: "/studio/upload/bulk",
    title: "Bulk upload",
    body: "Drag-and-drop queue with per-file progress and retries.",
  },
  {
    href: "/studio/drops",
    title: "Drops",
    body: "Create and manage Surf Drops by beach and capture window.",
  },
  {
    href: "/studio/media",
    title: "Media",
    body: "Manage your own media, publication and moderation status.",
  },
] as const;


export default function StudioHomePage() {
  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Your media"
        title="BeachHero studio"
        description="One account lets you browse, upload and manage your own media. Enter the beach and beach-local capture date manually; exact time is optional. New uploads stay private until you explicitly publish them."
        actions={
          <Link href="/studio/upload" className={primaryButtonClass}>
            Upload media
          </Link>
        }
      />
      <ul className="grid gap-4 sm:grid-cols-2">
        {SECTIONS.map((section) => (
          <li key={section.href} className="border border-zinc-200 bg-white p-5">
            <h2 className="text-lg font-semibold text-zinc-900">
              <Link href={section.href} className="hover:underline">
                {section.title}
              </Link>
            </h2>
            <p className="mt-2 text-sm leading-6 text-zinc-600">
              {section.body}
            </p>
          </li>
        ))}
      </ul>


      <ul className="flex flex-col gap-2 text-sm text-zinc-600">
        <li>
          <Link className="font-medium underline underline-offset-2" href="/settings/security">
            Account &amp; security
          </Link>
        </li>
        <li>
          <Link className="font-medium underline underline-offset-2" href="/beaches">
            Browse public media by beach and date — no sign-in required
          </Link>
        </li>
      </ul>

    </div>
  );
}
