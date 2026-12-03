"use client";

import { useActionState, useState } from "react";
import { signInAction, signUpAction, type AuthState } from "@/app/actions/auth";
import { SIGN_UP_PASSWORD_HINT, SIGN_UP_PASSWORD_MIN_LENGTH } from "@/lib/auth-password";
import styles from "./login-forms.module.css";

export function LoginForms({ next }: { next: string }) {
  const [signIn, signInFormAction, signingIn] = useActionState<AuthState, FormData>(signInAction, {});
  const [signUp, signUpFormAction, signingUp] = useActionState<AuthState, FormData>(signUpAction, {});
  const [signupEmail, setSignupEmail] = useState("");
  const emailInvalid = signUp.field === "email";
  const passwordInvalid = signUp.field === "password";
  return (
    <>
      <form className={`stack ${styles.form}`} action={signInFormAction} aria-labelledby="signin-heading">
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

      <form className={`stack ${styles.form}`} action={signUpFormAction} aria-labelledby="signup-heading">
        <h2 id="signup-heading">New photographer? Create an account</h2>
        <input type="hidden" name="next" value={next} />
        <label>
          Email
          <input
            type="email"
            name="email"
            autoComplete="email"
            value={signupEmail}
            onChange={(event) => setSignupEmail(event.target.value)}
            aria-invalid={emailInvalid || undefined}
            aria-describedby={emailInvalid ? "signup-error" : undefined}
            required
          />
        </label>
        <label>
          Password
          <input
            type="password"
            name="password"
            autoComplete="new-password"
            minLength={SIGN_UP_PASSWORD_MIN_LENGTH}
            aria-invalid={passwordInvalid || undefined}
            aria-describedby={passwordInvalid ? "signup-password-hint signup-error" : "signup-password-hint"}
            required
          />
        </label>
        <p id="signup-password-hint" className={`muted ${styles.hint}`}>{SIGN_UP_PASSWORD_HINT}</p>
        {signUp.error ? (
          <p id="signup-error" className="error" role="alert">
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
