"use client";

import { useActionState } from "react";
import { sendLegacyLinkAction, type AuthState } from "@/app/actions/auth";

export function VerifyLegacyForm() {
  const [state, action, pending] = useActionState<AuthState, FormData>(sendLegacyLinkAction, {});
  return (
    <form className="stack" action={action} aria-label="Confirm your existing account">
      {state.info ? <p className="notice" role="status">{state.info}</p> : null}
      <button disabled={pending}>{pending ? "Sending…" : "Email me an account confirmation link"}</button>
    </form>
  );
}
