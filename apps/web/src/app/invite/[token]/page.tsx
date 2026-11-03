import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  persistInvitePrefill,
  resolveInviteToken,
} from "@/lib/referrals/prefill";
import { createClient } from "@/lib/supabase/server";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";

export const metadata: Metadata = {
  title: "Photographer invite",
  robots: { index: false, follow: false },
};

type InvitePageProps = {
  params: Promise<{ token: string }>;
};

/**
 * Public referral landing (P-09).
 * Resolves the path token server-side (hash-only RPC via service role),
 * stores allowlisted prefill in an httpOnly cookie, and never renders the
 * raw token into analytics-friendly query strings after arrival.
 */
export default async function InviteLandingPage({ params }: InvitePageProps) {
  const { token } = await params;
  const prefill = await resolveInviteToken(token);

  if (!prefill) {
    return (
      <main className="mx-auto flex w-full max-w-lg flex-1 flex-col px-4 py-12 sm:px-6">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
          Invite unavailable
        </h1>
        <p className="mt-3 text-sm leading-6 text-zinc-600">
          This photographer invite is invalid, expired, or revoked. You can still
          sign in and run an optional find-footage search manually — it never
          unlocks private photos by itself.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link
            href="/sign-in?next=%2Fonboarding%2Ffind-footage"
            className={primaryButtonClass}
          >
            Sign in
          </Link>
          <Link href="/onboarding/find-footage" className={secondaryButtonClass}>
            Find footage manually
          </Link>
          <Link href="/beaches" className={secondaryButtonClass}>
            Browse beaches
          </Link>
        </div>
      </main>
    );
  }

  await persistInvitePrefill(prefill);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const continueHref = user
    ? "/onboarding/find-footage"
    : "/sign-in?next=%2Fonboarding%2Ffind-footage";

  // Signed-in users with roles go straight into the find-footage prompt.
  if (user) {
    redirect("/onboarding/find-footage");
  }

  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col px-4 py-12 sm:px-6">
      <p className="text-xs font-medium uppercase tracking-[0.14em] text-zinc-500">
        Photographer invite
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">
        Find possible photos from {prefill.beachName}
      </h1>
      <p className="mt-3 text-sm leading-6 text-zinc-600">
        <span className="font-medium text-zinc-800">
          {prefill.photographerDisplayName}
        </span>{" "}
        shared a BeachHero invite scoped to this beach
        {prefill.prefillLocalDate ? (
          <>
            {" "}
            on <span className="font-medium">{prefill.prefillLocalDate}</span>
          </>
        ) : null}
        . Signing in does not prove you are in any photo, does not award SurfHero
        hours, and never unlocks private media until the photographer separately
        authorizes a share.
      </p>
      <ul className="mt-6 list-disc space-y-2 pl-5 text-sm text-zinc-600">
        <li>Beach timezone: {prefill.beachTimezone}</li>
        <li>You will confirm beach, date, and approximate water time.</li>
        <li>Matching consent is explicit and can be withdrawn later.</li>
      </ul>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link href={continueHref} className={primaryButtonClass}>
          Continue with email code
        </Link>
        <Link href="/beaches" className={secondaryButtonClass}>
          Not now
        </Link>
      </div>
    </main>
  );
}
