import type { Metadata } from "next";
import Link from "next/link";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";

export const metadata: Metadata = {
  title: "Invite unavailable",
  robots: { index: false, follow: false },
};

export default function InviteInvalidPage() {
  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col px-4 py-12 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
        Invite unavailable
      </h1>
      <p className="mt-3 text-sm leading-6 text-zinc-600">
        This invite is invalid, expired, or revoked.
      </p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link
          href="/sign-in?next=%2Fonboarding%2Ffind-footage"
          className={primaryButtonClass}
        >
          Sign in
        </Link>
        <Link href="/beaches" className={secondaryButtonClass}>
          Beaches
        </Link>
      </div>
    </main>
  );
}
