"use client";

import { useActionState } from "react";
import { signInAction, signUpAction, type AuthState } from "@/app/actions/auth";

export function LoginForms({ next }: { next: string }) {
  const [signIn, signInFormAction, signingIn] = useActionState<AuthState, FormData>(signInAction, {});
  const [signUp, signUpFormAction, signingUp] = useActionState<AuthState, FormData>(signUpAction, {});
  return (
    <>
      <form className="stack" action={signInFormAction} aria-labelledby="signin-heading">
        <h2 id="signin-heading">Sign in</h2>
        <input type="hidden" name="next" value={next} />
        <label>
          Email
          <input type="email" name="email" autoComplete="email" required />
        </label>
        <label>
          Password
          <input type="password" name="password" autoComplete="current-password" required />
        </label>
        {signIn.error ? (
          <p className="error" role="alert">
            {signIn.error}
          </p>
        ) : null}
        <button type="submit" disabled={signingIn}>
          {signingIn ? "Signing in…" : "Sign in"}
        </button>
      </form>

      <form className="stack" action={signUpFormAction} aria-labelledby="signup-heading">
        <h2 id="signup-heading">New photographer? Create an account</h2>
        <input type="hidden" name="next" value={next} />
        <label>
          Email
          <input type="email" name="email" autoComplete="email" required />
        </label>
        <label>
          Password (8+ characters)
          <input type="password" name="password" autoComplete="new-password" minLength={8} required />
        </label>
        {signUp.error ? (
          <p className="error" role="alert">
            {signUp.error}
          </p>
        ) : null}
        {signUp.info ? (
          <p className="ok" role="status">
            {signUp.info}
          </p>
        ) : null}
        <button type="submit" className="secondary" disabled={signingUp}>
          {signingUp ? "Creating account…" : "Create account"}
        </button>
      </form>
    </>
  );
}
