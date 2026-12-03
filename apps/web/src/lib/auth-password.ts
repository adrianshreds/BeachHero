export const SIGN_UP_PASSWORD_MIN_LENGTH = 8;
export const SIGN_UP_PASSWORD_HINT =
  `Use at least ${SIGN_UP_PASSWORD_MIN_LENGTH} characters, including a letter (A–Z) and a number (0–9).`;

// Match the letters_digits setting in supabase/config.toml.
export function signUpPasswordError(password: string): string | undefined {
  if (password.length < SIGN_UP_PASSWORD_MIN_LENGTH) {
    return `Use at least ${SIGN_UP_PASSWORD_MIN_LENGTH} characters.`;
  }
  if (!/[a-z]/i.test(password)) return "Add a letter (A–Z) to your password.";
  if (!/[0-9]/.test(password)) return "Add a number (0–9) to your password.";
}
