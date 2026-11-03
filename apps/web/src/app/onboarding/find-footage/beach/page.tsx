import Link from "next/link";
import { redirect } from "next/navigation";
import { getAllBeaches } from "@/data/beaches";
import { readInvitePrefill } from "@/lib/referrals/prefill";
import { createClient } from "@/lib/supabase/server";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";

type BeachStepProps = {
  searchParams: Promise<{ beach_id?: string }>;
};

export default async function FindFootageBeachPage({
  searchParams,
}: BeachStepProps) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in?next=%2Fonboarding%2Ffind-footage%2Fbeach");
  }

  const params = await searchParams;
  const invite = await readInvitePrefill();

  const { data: beaches } = await supabase
    .from("beaches")
    .select("id, name, slug, timezone")
    .eq("is_public", true)
    .order("name");

  const beachOptions =
    beaches && beaches.length > 0
      ? beaches
      : getAllBeaches().map((b) => ({
          id: b.id,
          name: b.name,
          slug: b.slug,
          timezone: "America/Los_Angeles",
        }));

  const defaultBeachId =
    params.beach_id || invite?.beachId || beachOptions[0]?.id || "";

  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col px-4 py-12 sm:px-6">
      <p className="text-xs font-medium uppercase tracking-[0.14em] text-zinc-500">
        Find footage · 1 of 3
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">
        Which beach were you at?
      </h1>
      <p className="mt-3 text-sm leading-6 text-zinc-600">
        Confirm the beach for your private search. Times in the next step use
        that beach&apos;s timezone so midnight overlaps stay unambiguous.
      </p>

      <form
        action="/onboarding/find-footage/when"
        method="get"
        className="mt-8 space-y-4 border border-zinc-200 bg-white p-6"
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-800">Beach</span>
          <select
            name="beach_id"
            required
            defaultValue={defaultBeachId}
            className="rounded-md border border-zinc-300 px-3 py-2"
          >
            <option value="" disabled>
              Select a beach
            </option>
            {beachOptions.map((beach) => (
              <option key={beach.id} value={beach.id}>
                {beach.name} ({beach.timezone})
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap gap-3 pt-2">
          <button type="submit" className={primaryButtonClass}>
            Continue
          </button>
          <Link href="/onboarding/find-footage" className={secondaryButtonClass}>
            Back
          </Link>
        </div>
      </form>
    </main>
  );
}
