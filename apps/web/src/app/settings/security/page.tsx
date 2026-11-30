import {
  dismissPasswordPromptAction,
  setOptionalPasswordAction,
  signOutAction,
} from "@/app/actions/auth";
import { AuthForm } from "@/components/auth-form";
import { DeleteAccountForm } from "@/components/delete-account-form";
import {
  fetchProfile,
  shouldShowPasswordPrompt,
} from "@/lib/auth/profile";
import { userHasPasswordEnabled } from "@/lib/auth/password";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";

export default async function SecuritySettingsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/sign-in?next=/settings/security");
  }

  const profile = await fetchProfile(supabase, user.id);
  const hasPassword = userHasPasswordEnabled(user);
  const showPrompt = shouldShowPasswordPrompt(user, profile);

  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col px-4 py-12 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
        Account &amp; security
      </h1>
      <p className="mt-2 text-sm text-zinc-600">
        Role-neutral settings for every BeachHero account. Email one-time codes
        remain the default sign-in.
      </p>

      <section className="mt-8 rounded-lg border border-zinc-200 bg-white p-6 shadow-sm">
        <h2 className="text-base font-semibold text-zinc-900">Signed in as</h2>
        <p className="mt-1 text-sm text-zinc-700">{user.email}</p>
        <form action={signOutAction} className="mt-4">
          <button
            type="submit"
            className="rounded-md border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800"
          >
            Sign out
          </button>
        </form>
      </section>

      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-6 shadow-sm">
        <h2 className="text-base font-semibold text-zinc-900">
          Optional password
        </h2>
        {hasPassword ? (
          <p className="mt-2 text-sm text-zinc-600">
            A password is enabled on this account. You can still sign in with an
            email code anytime.
          </p>
        ) : (
          <>
            <p className="mt-2 text-sm text-zinc-600">
              Passwords are optional and never required to use BeachHero. Add
              one only if you want a backup sign-in method.
            </p>
            {showPrompt ? (
              <p className="mt-3 rounded-md bg-zinc-50 px-3 py-2 text-sm text-zinc-700">
                Suggestion: add a password for convenience. You can dismiss this
                anytime.
              </p>
            ) : null}
            <div className="mt-4">
              <AuthForm
                action={setOptionalPasswordAction}
                submitLabel="Save optional password"
                pendingLabel="Saving…"
              >
                <label className="flex flex-col gap-1 text-sm">
                  <span className="font-medium text-zinc-800">New password</span>
                  <input
                    type="password"
                    name="password"
                    autoComplete="new-password"
                    minLength={8}
                    required
                    className="rounded-md border border-zinc-300 px-3 py-2"
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  <span className="font-medium text-zinc-800">Confirm</span>
                  <input
                    type="password"
                    name="confirmation"
                    autoComplete="new-password"
                    minLength={8}
                    required
                    className="rounded-md border border-zinc-300 px-3 py-2"
                  />
                </label>
              </AuthForm>
            </div>
            {showPrompt ? (
              <form action={dismissPasswordPromptAction} className="mt-3">
                <button
                  type="submit"
                  className="text-sm font-medium text-zinc-600 underline"
                >
                  Dismiss suggestion
                </button>
              </form>
            ) : null}
          </>
        )}
      </section>

      <section className="mt-6 rounded-lg border border-red-200 bg-white p-6 shadow-sm">
        <h2 className="text-base font-semibold text-zinc-900">Delete account</h2>
        <p className="mt-2 text-sm text-zinc-600">
          Permanently deletes your account, your uploads and every stored file,
          including uploads hidden by moderation. This cannot be undone.
        </p>
        <DeleteAccountForm />
      </section>
    </main>
  );
}
