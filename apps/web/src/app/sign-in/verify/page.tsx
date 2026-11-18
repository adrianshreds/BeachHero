import type { Metadata } from "next";
import Link from "next/link";
import { sendEmailOtpAction, verifyEmailOtpAction } from "@/app/actions/auth";
import { AuthForm } from "@/components/auth-form";
import { appendSafeNext, safeRedirectPath } from "@/lib/auth/safe-redirect";

export const metadata: Metadata = { title: "Enter your code" };

type VerifyPageProps = {
  searchParams: Promise<{ email?: string; next?: string }>;
};

export default async function VerifySignInPage({ searchParams }: VerifyPageProps) {
  const params = await searchParams;
  const email = params.email?.trim() ?? "";
  const next = safeRedirectPath(params.next);

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-12 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
        Enter your code
      </h1>
      <p className="mt-2 text-sm text-zinc-600">
        {email
          ? `We sent a one-time code to ${email}. It expires after a short time.`
          : "Enter the one-time code from your email."}
      </p>

      <div className="mt-8 rounded-lg border border-zinc-200 bg-white p-6 shadow-sm">
        <AuthForm
          action={verifyEmailOtpAction}
          submitLabel="Verify and continue"
          pendingLabel="Verifying…"
        >
          <input type="hidden" name="email" value={email} />
          {next ? <input type="hidden" name="next" value={next} /> : null}
          <label className="flex flex-col gap-1 text-sm" htmlFor="verify-token">
            <span className="font-medium text-zinc-800">6-digit code</span>
            <input
              id="verify-token"
              name="token"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={8}
              required
              className="rounded-md border border-zinc-300 px-3 py-2 tracking-widest"
            />
          </label>
        </AuthForm>

        {email ? (
          <div className="mt-6 border-t border-zinc-100 pt-4">
            <p className="mb-2 text-xs text-zinc-500">Didn’t get it?</p>
            <AuthForm
              action={sendEmailOtpAction}
              submitLabel="Resend code"
              pendingLabel="Resending…"
            >
              <input type="hidden" name="email" value={email} />
              {next ? <input type="hidden" name="next" value={next} /> : null}
            </AuthForm>
          </div>
        ) : null}
      </div>

      <p className="mt-4 text-sm text-zinc-600">
        <Link
          href={appendSafeNext("/sign-in", next)}
          className="font-medium text-zinc-900 underline"
        >
          Use a different email
        </Link>
      </p>
    </main>
  );
}
