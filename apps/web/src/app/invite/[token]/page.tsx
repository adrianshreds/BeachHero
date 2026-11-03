import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { resolveInviteToken } from "@/lib/referrals/prefill";
import { isPlausibleReferralToken } from "@/lib/referrals/token";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";

export const metadata: Metadata = {
  title: "Photographer invite",
  robots: { index: false, follow: false },
};

type InvitePageProps = {
  params: Promise<{ token: string }>;
};

/**
 * Public invite entry (P-09). Valid tokens hand off to the Route Handler that
 * may set cookies — Server Components must not mutate cookies while rendering.
 */
export default async function InviteLandingPage({ params }: InvitePageProps) {
  const { token } = await params;

  if (!isPlausibleReferralToken(token)) {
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

  const prefill = await resolveInviteToken(token);
  if (!prefill) {
    redirect("/invite/invalid");
  }

  // Cookie write happens in the Route Handler, not during this render.
  redirect(`/api/invite/${encodeURIComponent(token)}`);
}
