import Link from "next/link";
import {
  createFindFootageDraftAction,
  skipFindFootageNow,
} from "@/app/actions/onboarding";
import { AuthForm } from "@/components/auth-form";
import { getAllBeaches } from "@/data/beaches";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";

export default async function FindFootageOnboardingPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in");
  }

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

  // Prefer a calendar date in a Pacific beach zone for the default label; the
  // submitted local_surf_date is still validated against the chosen beach TZ.
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col px-4 py-12 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
        Did a photographer capture your last surf?
      </h1>
      <p className="mt-2 text-sm text-zinc-600">
        Optional. Creates a <strong>private media-discovery</strong> request —
        not SurfHero hours, not GPS proof, and not automatic access to private
        photos. Full referral matching ships in HERO-24.
      </p>

      <div className="mt-8 rounded-lg border border-zinc-200 bg-white p-6 shadow-sm">
        <AuthForm
          action={createFindFootageDraftAction}
          submitLabel="Start private search"
          pendingLabel="Saving…"
        >
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-zinc-800">Beach</span>
            <select
              name="beach_id"
              required
              className="rounded-md border border-zinc-300 px-3 py-2"
              defaultValue=""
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
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-zinc-800">Local surf date</span>
            <input
              type="date"
              name="local_surf_date"
              required
              defaultValue={today}
              className="rounded-md border border-zinc-300 px-3 py-2"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-zinc-800">
              Approx start (beach local time)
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
              Approx end (beach local time)
            </span>
            <input
              type="datetime-local"
              name="approx_end_at"
              required
              className="rounded-md border border-zinc-300 px-3 py-2"
            />
            <span className="text-xs text-zinc-500">
              Times are interpreted in the selected beach&apos;s timezone, not
              your browser or server clock.
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-zinc-700">
            <input type="checkbox" name="consent" required className="mt-1" />
            <span>
              I understand this search stays private, does not prove identity,
              and does not award SurfHero hours by itself.
            </span>
          </label>
        </AuthForm>
      </div>

      <form action={skipFindFootageNow} className="mt-4">
        <button
          type="submit"
          className="text-sm font-medium text-zinc-700 underline"
        >
          Not now — go to surfer home
        </button>
      </form>

      <p className="mt-6 text-xs text-zinc-500">
        Have a photographer invite link? After HERO-24,{" "}
        <Link href="/invite/preview" className="underline">
          /invite/[token]
        </Link>{" "}
        will prefill this flow.
      </p>
    </main>
  );
}
