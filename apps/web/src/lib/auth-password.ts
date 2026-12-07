export const SIGN_UP_PASSWORD_MIN_LENGTH = 8;

// Account passwords need letters and digits (the same rule as the settings page).
export function signUpPasswordError(password: string) {
  if (password.length < SIGN_UP_PASSWORD_MIN_LENGTH) {
    return "passwordTooShort";
  }
  if (!/[a-z]/i.test(password)) return "passwordLetter";
  if (!/[0-9]/.test(password)) return "passwordNumber";
}
