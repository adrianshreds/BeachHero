import Link from "next/link";
import { fetchUserRoles } from "@/lib/auth/profile";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";

type AppHomeProps = {
  searchParams: Promise<{ findFootage?: string }>;
};

export default async function SurferAppHome({ searchParams }: AppHomeProps) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in?next=/app");
  }

  const roles = await fetchUserRoles(supabase, user.id);
  if (!roles.includes("surfer") && !roles.includes("moderator")) {
    redirect("/onboarding/role?error=wrong-role");
  }

  const params = await searchParams;

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 py-10 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
        Surfer home
      </h1>
      <p className="mt-2 text-sm text-zinc-600">
        Web sessions are <strong>self-reported</strong> — never presented as
        GPS-verified. Functional session logging arrives in later issues.
      </p>
      {params.findFootage === "submitted" ? (
        <p
          role="status"
          className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
        >
          Private footage search submitted. Results and matching come in later
          waves — this never auto-awards SurfHero hours.
        </p>
      ) : null}
      <ul className="mt-8 flex flex-col gap-3 text-sm">
        <li>
          <Link className="font-medium underline" href="/settings/security">
            Account &amp; security
          </Link>
        </li>
        <li>
          <Link className="font-medium underline" href="/onboarding/find-footage">
            Find last-surf footage (optional)
          </Link>
        </li>
        {roles.includes("photographer") ? (
          <li>
            <Link className="font-medium underline" href="/studio">
              Switch to photographer studio
            </Link>
          </li>
        ) : null}
      </ul>
    </main>
  );
}
