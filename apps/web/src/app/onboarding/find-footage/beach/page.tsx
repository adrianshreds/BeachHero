import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getAllBeaches } from "@/data/beaches";
import { readLiveInvitePrefill } from "@/lib/referrals/prefill";
import { redirectIfStaleInviteCookie } from "@/lib/referrals/stale-cookie";
import { createClient } from "@/lib/supabase/server";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";

export const metadata: Metadata = { title: "Which beach" };

type BeachStepProps = {
  searchParams: Promise<{ beach_id?: string }>;
};

export default async function FindFootageBeachPage({
  searchParams,
}: BeachStepProps) {
  await connection();
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in?next=%2Fonboarding%2Ffind-footage%2Fbeach");
  }

  const params = await searchParams;
  await redirectIfStaleInviteCookie("/onboarding/find-footage/beach");
  const invite = await readLiveInvitePrefill();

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
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
        Beach
      </h1>

      <form
        action="/onboarding/find-footage/when"
        method="get"
        className="mt-8 space-y-4"
      >
        <label className="flex flex-col gap-1 text-sm" htmlFor="find-footage-beach-beach-id">
          <span className="sr-only">Beach</span>
          <select
            id="find-footage-beach-beach-id"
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
                {beach.name}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap gap-3">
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
