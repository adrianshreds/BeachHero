export const SIGN_UP_PASSWORD_MIN_LENGTH = 8;

// Match the letters_digits setting in supabase/config.toml.
export function signUpPasswordError(password: string) {
  if (password.length < SIGN_UP_PASSWORD_MIN_LENGTH) {
    return "passwordTooShort";
  }
  if (!/[a-z]/i.test(password)) return "passwordLetter";
  if (!/[0-9]/.test(password)) return "passwordNumber";
}
