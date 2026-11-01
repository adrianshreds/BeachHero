import { selectRolesAction } from "@/app/actions/auth";
import { AuthForm } from "@/components/auth-form";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";

type RolePageProps = {
  searchParams: Promise<{ error?: string }>;
};

export default async function OnboardingRolePage({ searchParams }: RolePageProps) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in");
  }

  const params = await searchParams;

  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col px-4 py-12 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
        How will you use BeachHero?
      </h1>
      <p className="mt-2 text-sm text-zinc-600">
        Choose one or both. You can change roles later. Moderators are granted
        separately by admins.
      </p>
      {params.error === "wrong-role" ? (
        <p role="alert" className="mt-4 text-sm text-amber-800">
          That area needs a different role. Pick the roles you need below.
        </p>
      ) : null}

      <div className="mt-8 rounded-lg border border-zinc-200 bg-white p-6 shadow-sm">
        <AuthForm
          action={selectRolesAction}
          submitLabel="Continue"
          pendingLabel="Saving…"
        >
          <fieldset className="flex flex-col gap-3">
            <legend className="sr-only">Roles</legend>
            <label className="flex items-start gap-3 rounded-md border border-zinc-200 p-3">
              <input
                type="checkbox"
                name="roles"
                value="surfer"
                defaultChecked
                className="mt-1"
              />
              <span>
                <span className="block font-medium text-zinc-900">Surfer</span>
                <span className="text-sm text-zinc-600">
                  Log self-reported sessions and find footage. Not GPS-verified
                  on the web.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-3 rounded-md border border-zinc-200 p-3">
              <input type="checkbox" name="roles" value="photographer" className="mt-1" />
              <span>
                <span className="block font-medium text-zinc-900">
                  Photographer
                </span>
                <span className="text-sm text-zinc-600">
                  Upload Surf Drops, share referral links, review “That’s me”
                  claims.
                </span>
              </span>
            </label>
          </fieldset>
        </AuthForm>
      </div>
    </main>
  );
}
