import type { Metadata } from "next";
import Link from "next/link";
import {
  sendEmailOtpAction,
  signInWithPasswordAction,
} from "@/app/actions/auth";
import { AuthForm } from "@/components/auth-form";
import { appendSafeNext, safeRedirectPath } from "@/lib/auth/safe-redirect";

export const metadata: Metadata = { title: "Sign in" };

type SignInPageProps = {
  searchParams: Promise<{ next?: string; mode?: string }>;
};

export default async function SignInPage({ searchParams }: SignInPageProps) {
  const params = await searchParams;
  const passwordMode = params.mode === "password";
  const next = safeRedirectPath(params.next);

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-12 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
        Sign in to BeachHero
      </h1>
      <p className="mt-2 text-sm text-zinc-600">
        {passwordMode
          ? "Use the optional password you added in Settings. Email-code sign-in remains available."
          : "We’ll email a one-time code. No password needed to get started."}
      </p>

      <div className="mt-8 rounded-lg border border-zinc-200 bg-white p-6 shadow-sm">
        {passwordMode ? (
          <AuthForm
            action={signInWithPasswordAction}
            submitLabel="Sign in with password"
            pendingLabel="Signing in…"
          >
            {next ? <input type="hidden" name="next" value={next} /> : null}
            <label className="flex flex-col gap-1 text-sm" htmlFor="sign-in-password-email">
              <span className="font-medium text-zinc-800">Email</span>
              <input
                id="sign-in-password-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                className="rounded-md border border-zinc-300 px-3 py-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm" htmlFor="sign-in-password">
              <span className="font-medium text-zinc-800">Password</span>
              <input
                id="sign-in-password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                className="rounded-md border border-zinc-300 px-3 py-2"
              />
            </label>
          </AuthForm>
        ) : (
          <AuthForm
            action={sendEmailOtpAction}
            submitLabel="Email me a code"
            pendingLabel="Sending code…"
          >
            {next ? <input type="hidden" name="next" value={next} /> : null}
            <label className="flex flex-col gap-1 text-sm" htmlFor="sign-in-code-email">
              <span className="font-medium text-zinc-800">Email</span>
              <input
                id="sign-in-code-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                className="rounded-md border border-zinc-300 px-3 py-2"
              />
            </label>
          </AuthForm>
        )}
      </div>

      <p className="mt-4 text-sm text-zinc-600">
        {passwordMode ? (
          <>
            Prefer a code?{" "}
            <Link
              href={appendSafeNext("/sign-in", next)}
              className="font-medium text-zinc-900 underline"
            >
              Email me a code
            </Link>
          </>
        ) : (
          <>
            Already set an optional password?{" "}
            <Link
              href={appendSafeNext("/sign-in?mode=password", next)}
              className="font-medium text-zinc-900 underline"
            >
              Sign in with password
            </Link>
          </>
        )}
      </p>
    </main>
  );
}
