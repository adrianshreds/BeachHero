/** Client-side password rules aligned with local Supabase minimum_password_length. */
export const PASSWORD_MIN_LENGTH = 8;

export type PasswordValidation =
  | { ok: true }
  | { ok: false; message: string };

export function validatePassword(password: string): PasswordValidation {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return {
      ok: false,
      message: `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
    };
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return {
      ok: false,
      message: "Include at least one letter and one number.",
    };
  }
  return { ok: true };
}

export function passwordsMatch(
  password: string,
  confirmation: string,
): PasswordValidation {
  if (password !== confirmation) {
    return { ok: false, message: "Passwords do not match." };
  }
  return { ok: true };
}

export function userHasPasswordEnabled(user: {
  user_metadata?: Record<string, unknown> | null;
}): boolean {
  return user.user_metadata?.password_enabled === true;
}
