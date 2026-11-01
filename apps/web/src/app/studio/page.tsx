import Link from "next/link";
import { fetchUserRoles } from "@/lib/auth/profile";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";

export default async function StudioHomePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in?next=/studio");
  }

  const roles = await fetchUserRoles(supabase, user.id);
  if (!roles.includes("photographer") && !roles.includes("moderator")) {
    redirect("/onboarding/role?error=wrong-role");
  }

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 py-10 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
        Photographer studio
      </h1>
      <p className="mt-2 text-sm text-zinc-600">
        Uploads and Surf Drops land in Wave 2. Account security (including
        optional password) lives under role-neutral settings.
      </p>
      <ul className="mt-8 flex flex-col gap-3 text-sm">
        <li>
          <Link className="font-medium underline" href="/settings/security">
            Account &amp; security
          </Link>
        </li>
        {roles.includes("surfer") ? (
          <li>
            <Link className="font-medium underline" href="/app">
              Switch to surfer home
            </Link>
          </li>
        ) : null}
      </ul>
    </main>
  );
}
