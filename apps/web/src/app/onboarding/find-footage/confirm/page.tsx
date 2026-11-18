import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { createFindFootageDraftAction } from "@/app/actions/onboarding";
import { AuthForm } from "@/components/auth-form";
import { secondaryButtonClass } from "@/components/ui-links";
import { readLiveInvitePrefill } from "@/lib/referrals/prefill";
import { redirectIfStaleInviteCookie } from "@/lib/referrals/stale-cookie";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Confirm" };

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
  await connection();
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in?next=%2Fonboarding%2Ffind-footage%2Fconfirm");
  }

  const params = await searchParams;
  await redirectIfStaleInviteCookie("/onboarding/find-footage/confirm");
  const invite = await readLiveInvitePrefill();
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
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
        Consent
      </h1>
      <p className="mt-3 text-sm text-zinc-600">
        {beach.name} · {localDate} · {approxStart.replace("T", " ")}–
        {approxEnd.replace("T", " ")} ({beach.timezone})
      </p>

      <div className="mt-8">
        <AuthForm
          action={createFindFootageDraftAction}
          submitLabel="Search privately"
          pendingLabel="Saving…"
        >
          <input type="hidden" name="beach_id" value={beach.id} />
          <input type="hidden" name="local_surf_date" value={localDate} />
          <input type="hidden" name="approx_start_at" value={approxStart} />
          <input type="hidden" name="approx_end_at" value={approxEnd} />
          <label className="flex items-start gap-2 text-sm text-zinc-700" htmlFor="find-footage-confirm-consent">
            <input id="find-footage-confirm-consent" type="checkbox" name="consent" required className="mt-1" />
            <span>
              Use this beach and time privately for possible footage matches. Not
              identity proof.
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-zinc-500" htmlFor="find-footage-confirm-force-new">
            <input id="find-footage-confirm-force-new" type="checkbox" name="force_new" className="mt-1" />
            <span>Create another search for this beach and day</span>
          </label>
        </AuthForm>
      </div>

      <Link
        href={`/onboarding/find-footage/when?${whenQuery.toString()}`}
        className={`mt-4 inline-flex ${secondaryButtonClass}`}
      >
        Back
      </Link>
    </main>
  );
}
