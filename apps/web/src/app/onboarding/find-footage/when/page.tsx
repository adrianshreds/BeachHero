import Link from "next/link";
import { redirect } from "next/navigation";
import { readInvitePrefill } from "@/lib/referrals/prefill";
import { createClient } from "@/lib/supabase/server";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";

type WhenStepProps = {
  searchParams: Promise<{ beach_id?: string }>;
};

export default async function FindFootageWhenPage({
  searchParams,
}: WhenStepProps) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in?next=%2Fonboarding%2Ffind-footage%2Fwhen");
  }

  const params = await searchParams;
  const invite = await readInvitePrefill();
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
      <p className="text-xs font-medium uppercase tracking-[0.14em] text-zinc-500">
        Find footage · 2 of 3
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">
        About when were you in the water?
      </h1>
      <p className="mt-3 text-sm leading-6 text-zinc-600">
        Use approximate start and end in{" "}
        <strong>{beach.name}</strong> local time (
        <span className="font-mono text-xs">{beach.timezone}</span>). Broad
        windows are fine; exact minutes are not required. Cross-midnight sessions
        are supported when end is after start in beach-local wall time.
      </p>

      <form
        action="/onboarding/find-footage/confirm"
        method="get"
        className="mt-8 space-y-4 border border-zinc-200 bg-white p-6"
      >
        <input type="hidden" name="beach_id" value={beach.id} />
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-800">Local surf date</span>
          <input
            type="date"
            name="local_surf_date"
            required
            defaultValue={defaultDate}
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-800">
            Approx start (beach local)
          </span>
          <input
            type="datetime-local"
            name="approx_start_at"
            required
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-800">
            Approx end (beach local)
          </span>
          <input
            type="datetime-local"
            name="approx_end_at"
            required
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
          <span className="text-xs text-zinc-500">
            Interpreted in {beach.timezone}, not your browser clock.
          </span>
        </label>
        <div className="flex flex-wrap gap-3 pt-2">
          <button type="submit" className={primaryButtonClass}>
            Continue to consent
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
