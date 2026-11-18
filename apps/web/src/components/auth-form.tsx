"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";
type ActionResult = {
  ok: boolean;
  message?: string;
  redirectTo?: string;
};

type AuthFormProps = {
  action: (
    prev: ActionResult | null,
    formData: FormData,
  ) => Promise<ActionResult>;
  children: React.ReactNode;
  submitLabel: string;
  pendingLabel?: string;
};

export function AuthForm({
  action,
  children,
  submitLabel,
  pendingLabel = "Working…",
}: AuthFormProps) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState(action, null);

  useEffect(() => {
    if (state?.ok && state.redirectTo) {
      router.push(state.redirectTo);
    }
  }, [state, router]);

  return (
    <form
      action={formAction}
      aria-busy={pending || undefined}
      className="flex flex-col gap-4"
    >
      {children}
      {state?.message ? (
        <p
          role={state.ok ? "status" : "alert"}
          className={
            state.ok
              ? "text-sm text-emerald-700"
              : "text-sm text-red-700"
          }
        >
          {state.message}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-zinc-900 px-4 py-2.5 text-sm font-medium text-zinc-50 disabled:opacity-60"
      >
        {pending ? pendingLabel : submitLabel}
      </button>
    </form>
  );
}
