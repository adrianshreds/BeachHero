import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { readLiveInvitePrefill } from "@/lib/referrals/prefill";
import { redirectIfStaleInviteCookie } from "@/lib/referrals/stale-cookie";
import { createClient } from "@/lib/supabase/server";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";

export const metadata: Metadata = { title: "When were you out" };

type WhenStepProps = {
  searchParams: Promise<{ beach_id?: string }>;
};

export default async function FindFootageWhenPage({
  searchParams,
}: WhenStepProps) {
  await connection();
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in?next=%2Fonboarding%2Ffind-footage%2Fwhen");
  }

  const params = await searchParams;
  await redirectIfStaleInviteCookie("/onboarding/find-footage/when");
  const invite = await readLiveInvitePrefill();
  const beachId = params.beach_id || invite?.beachId;
  if (!beachId) {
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

  const inviteDate =
    invite && invite.beachId === beach.id ? invite.prefillLocalDate : null;
  const defaultDate =
    inviteDate ??
    new Intl.DateTimeFormat("en-CA", {
      timeZone: beach.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col px-4 py-12 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
        Date and time
      </h1>
      <p className="mt-2 text-sm text-zinc-500">
        {beach.name} · {beach.timezone}
      </p>

      <form
        action="/onboarding/find-footage/confirm"
        method="get"
        className="mt-8 space-y-4"
      >
        <input type="hidden" name="beach_id" value={beach.id} />
        <label className="flex flex-col gap-1 text-sm" htmlFor="find-footage-when-local-surf-date">
          <span className="font-medium text-zinc-800">Date</span>
          <input
            id="find-footage-when-local-surf-date"
            type="date"
            name="local_surf_date"
            required
            defaultValue={defaultDate}
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm" htmlFor="find-footage-when-approx-start-at">
          <span className="font-medium text-zinc-800">Start</span>
          <input
            id="find-footage-when-approx-start-at"
            type="datetime-local"
            name="approx_start_at"
            required
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm" htmlFor="find-footage-when-approx-end-at">
          <span className="font-medium text-zinc-800">End</span>
          <input
            id="find-footage-when-approx-end-at"
            type="datetime-local"
            name="approx_end_at"
            required
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
        <div className="flex flex-wrap gap-3 pt-2">
          <button type="submit" className={primaryButtonClass}>
            Continue
          </button>
          <Link
            href={`/onboarding/find-footage/beach?beach_id=${beach.id}`}
            className={secondaryButtonClass}
          >
            Back
          </Link>
        </div>
      </form>
    </main>
  );
}
