import type { Metadata } from "next";
import { saveDisplayNameAction } from "@/app/actions/auth";
import { AuthForm } from "@/components/auth-form";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";

export const metadata: Metadata = { title: "Choose your role" };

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
  const { data: profile } = await supabase
    .from("profiles")
    .select("display_name")
    .eq("id", user.id)
    .maybeSingle();

  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col px-4 py-12 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
        Set up your BeachHero profile
      </h1>
      <p className="mt-2 text-sm text-zinc-600">
        Choose a public display name. One BeachHero account can browse beaches
        and upload or manage your own media in Studio. Your email username is
        never used as a public name.
      </p>
      {params.error === "wrong-role" ? (
        <p role="alert" className="mt-4 text-sm text-amber-800">
          That area isn&apos;t available to your account. You can still browse
          beaches and use Studio for your own media.
        </p>
      ) : null}

      <div className="mt-8 rounded-lg border border-zinc-200 bg-white p-6 shadow-sm">
        <AuthForm
          action={saveDisplayNameAction}
          submitLabel="Continue"
          pendingLabel="Saving…"
        >
          <label className="flex flex-col gap-1 text-sm" htmlFor="role-display-name">
            <span className="font-medium text-zinc-800">Public display name</span>
            <input
              id="role-display-name"
              name="display_name"
              type="text"
              required
              minLength={2}
              maxLength={40}
              autoComplete="nickname"
              defaultValue={profile?.display_name ?? ""}
              placeholder="e.g. Rincon Regular"
              className="rounded-md border border-zinc-300 px-3 py-2"
            />
            <span className="text-xs text-zinc-500">
              Shown on public profiles. Not your email.
            </span>
          </label>
        </AuthForm>
      </div>
    </main>
  );
}
