import Link from "next/link";
import { redirect } from "next/navigation";
import { skipFindFootageNow } from "@/app/actions/onboarding";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { readInvitePrefill } from "@/lib/referrals/prefill";
import { createClient } from "@/lib/supabase/server";

export default async function FindFootagePromptPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in?next=%2Fonboarding%2Ffind-footage");
  }

  const invite = await readInvitePrefill();

  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col px-4 py-12 sm:px-6">
      <p className="text-xs font-medium uppercase tracking-[0.14em] text-zinc-500">
        Optional onboarding
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">
        Did a photographer capture your last surf?
      </h1>
      <p className="mt-3 text-sm leading-6 text-zinc-600">
        Finding footage is optional and skippable. It creates a{" "}
        <strong>private media-discovery</strong> request — not SurfHero hours,
        not GPS proof, and not automatic access to private photos.
      </p>

      {invite ? (
        <div className="mt-6 border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-950">
          Invite prefill ready for{" "}
          <strong>{invite.beachName}</strong>
          {invite.prefillLocalDate ? (
            <>
              {" "}
              on <strong>{invite.prefillLocalDate}</strong>
            </>
          ) : null}{" "}
          from {invite.photographerDisplayName}. You can edit any field before
          consenting.
        </div>
      ) : null}

      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        <Link
          href="/onboarding/find-footage/beach"
          className={primaryButtonClass}
        >
          Yes, find my footage
        </Link>
        <form action={skipFindFootageNow}>
          <button type="submit" className={secondaryButtonClass}>
            Not now
          </button>
        </form>
      </div>

      <p className="mt-8 text-xs leading-5 text-zinc-500">
        Have a booth QR or photographer link? Open{" "}
        <span className="font-mono">/invite/…</span> first so beach and date can
        prefill. Invalid invites degrade to this manual path.
      </p>
    </main>
  );
}
