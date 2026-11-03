import Link from "next/link";
import { redirect } from "next/navigation";
import { skipFindFootageNow } from "@/app/actions/onboarding";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { readLiveInvitePrefill } from "@/lib/referrals/prefill";
import { createClient } from "@/lib/supabase/server";

export default async function FindFootagePromptPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in?next=%2Fonboarding%2Ffind-footage");
  }

  const invite = await readLiveInvitePrefill();

  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col px-4 py-12 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
        Find footage from your last surf?
      </h1>
      {invite ? (
        <p className="mt-3 text-sm text-zinc-600">
          Prefill: {invite.beachName}
          {invite.prefillLocalDate ? ` · ${invite.prefillLocalDate}` : ""}
        </p>
      ) : (
        <p className="mt-3 text-sm text-zinc-600">Optional. You can skip.</p>
      )}

      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        <Link
          href="/onboarding/find-footage/beach"
          className={primaryButtonClass}
        >
          Continue
        </Link>
        <form action={skipFindFootageNow}>
          <button type="submit" className={secondaryButtonClass}>
            Not now
          </button>
        </form>
      </div>
    </main>
  );
}
