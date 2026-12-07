// Server code only (the list is ~74 kB): imported by the server actions, never by a client component.
import { PASSWORD_MAX_LENGTH, SIGN_UP_PASSWORD_MIN_LENGTH } from "./auth-password.ts";
import { COMMON_PASSWORDS } from "./common-passwords.ts";

// New passwords: long, with no composition rules (length is what helps), not one of the ~10,000 most common
// passwords (case-insensitive, with simple letter-for-symbol swaps undone and leading or trailing digits and
// symbols ignored), and not made of the person's own email name. Passwords set before this rule (8+ characters)
// still sign in: this runs only when a password is saved.
const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i" };
/** Lowercase, simple leet undone, and only letters and digits kept. */
export const normalizePassword = (text: string) =>
  [...text.toLowerCase()].map((char) => LEET[char] ?? char).join("").replace(/[^\p{L}\p{N}]/gu, "");
const lettersAndDigits = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

let common: Set<string> | undefined;
function commonSet() {
  return common ??= new Set(COMMON_PASSWORDS.split("\n").map(normalizePassword).filter((entry) => entry.length >= 4));
}

export function isCommonPassword(password: string) {
  const list = commonSet();
  const whole = normalizePassword(password);
  // "Sunshine2026!" and "2026sunshine" are the list word with a year or symbols around it.
  const core = normalizePassword(password.replace(/^[\d\W_]+|[\d\W_]+$/gu, ""));
  const half = whole.length % 2 === 0 ? whole.slice(0, whole.length / 2) : "";
  // Counting up or down ("123456789012", "9876543210987") is as easy to guess as anything on the list.
  const digits = password.replace(/\D/g, "");
  const counting = digits.length === lettersAndDigits(password).length &&
    ("1234567890".repeat(4).includes(digits) || "0987654321".repeat(4).includes(digits));
  return counting || list.has(whole) || (core.length >= 4 && list.has(core)) || (half !== "" && half.repeat(2) === whole && list.has(half)) ||
    /^(.)\1+$/u.test(whole) || lettersAndDigits(password).length < 6;
}

export type PasswordProblem = "passwordTooShort" | "passwordTooLong" | "passwordCommon" | "passwordEmail";

export function signUpPasswordError(password: string, email?: string): PasswordProblem | undefined {
  if ([...password].length < SIGN_UP_PASSWORD_MIN_LENGTH) return "passwordTooShort";
  if (password.length > PASSWORD_MAX_LENGTH) return "passwordTooLong";
  if (isCommonPassword(password)) return "passwordCommon";
  const name = lettersAndDigits((email ?? "").split("@")[0] ?? "");
  if (name.length >= 4 && lettersAndDigits(password).includes(name)) return "passwordEmail";
}
