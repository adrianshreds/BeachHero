import Link from "next/link";
import { redirect } from "next/navigation";
import { createFindFootageDraftAction } from "@/app/actions/onboarding";
import { AuthForm } from "@/components/auth-form";
import { secondaryButtonClass } from "@/components/ui-links";
import { readInvitePrefill } from "@/lib/referrals/prefill";
import { createClient } from "@/lib/supabase/server";

type ConfirmStepProps = {
  searchParams: Promise<{
    beach_id?: string;
    local_surf_date?: string;
    approx_start_at?: string;
    approx_end_at?: string;
  }>;
};

export default async function FindFootageConfirmPage({
  searchParams,
}: ConfirmStepProps) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in?next=%2Fonboarding%2Ffind-footage%2Fconfirm");
  }

  const params = await searchParams;
  const invite = await readInvitePrefill();
  const beachId = params.beach_id || invite?.beachId;
  const localDate = params.local_surf_date || invite?.prefillLocalDate;
  const approxStart = params.approx_start_at;
  const approxEnd = params.approx_end_at;

  if (!beachId || !localDate || !approxStart || !approxEnd) {
    redirect("/onboarding/find-footage/beach");
  }

  const { data: beach } = await supabase
    .from("beaches")
    .select("id, name, timezone")
    .eq("id", beachId)
    .eq("is_public", true)
    .maybeSingle();

  if (!beach) {
    redirect("/onboarding/find-footage/beach");
  }

  const whenQuery = new URLSearchParams({
    beach_id: beach.id,
    local_surf_date: localDate,
    approx_start_at: approxStart,
    approx_end_at: approxEnd,
  });

  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col px-4 py-12 sm:px-6">
      <p className="text-xs font-medium uppercase tracking-[0.14em] text-zinc-500">
        Find footage · 3 of 3
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">
        Confirm private matching consent
      </h1>
      <p className="mt-3 text-sm leading-6 text-zinc-600">
        We will store this beach/time privately to look for{" "}
        <strong>possible</strong> footage. It does not prove your identity, does
        not create SurfHero hours, and does not unlock private media until a
        photographer separately authorizes a share. You can withdraw later.
      </p>

      <dl className="mt-6 space-y-2 border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm text-zinc-700">
        <div className="flex justify-between gap-4">
          <dt className="text-zinc-500">Beach</dt>
          <dd className="font-medium">{beach.name}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-zinc-500">Timezone</dt>
          <dd className="font-mono text-xs">{beach.timezone}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-zinc-500">Local date</dt>
          <dd className="font-medium">{localDate}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-zinc-500">Approx window</dt>
          <dd className="text-right font-medium">
            {approxStart.replace("T", " ")} → {approxEnd.replace("T", " ")}
          </dd>
        </div>
        {invite?.photographerDisplayName ? (
          <div className="flex justify-between gap-4">
            <dt className="text-zinc-500">Invite from</dt>
            <dd className="font-medium">{invite.photographerDisplayName}</dd>
          </div>
        ) : null}
      </dl>

      <div className="mt-8 border border-zinc-200 bg-white p-6">
        <AuthForm
          action={createFindFootageDraftAction}
          submitLabel="Consent and search"
          pendingLabel="Searching privately…"
        >
          <input type="hidden" name="beach_id" value={beach.id} />
          <input type="hidden" name="local_surf_date" value={localDate} />
          <input type="hidden" name="approx_start_at" value={approxStart} />
          <input type="hidden" name="approx_end_at" value={approxEnd} />
          <label className="flex items-start gap-2 text-sm text-zinc-700">
            <input type="checkbox" name="consent" required className="mt-1" />
            <span>
              I explicitly opt in to private historical matching for this
              request. Consent is not default-enabled. I understand this is not
              identity verification and not SurfHero credit.
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-zinc-600">
            <input type="checkbox" name="force_new" className="mt-1" />
            <span>
              Create another search even if I already have one for this beach and
              day.
            </span>
          </label>
        </AuthForm>
      </div>

      <Link
        href={`/onboarding/find-footage/when?${whenQuery.toString()}`}
        className={`mt-4 inline-flex ${secondaryButtonClass}`}
      >
        Back to edit times
      </Link>
    </main>
  );
}
