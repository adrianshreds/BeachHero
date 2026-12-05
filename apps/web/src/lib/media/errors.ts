import type { MessageKey, Translator } from "../i18n/messages.ts";
import { MAX_CLIP_SECONDS } from "./rules.ts";

const publishErrors = [
  "uploadUnknown", "publishSignIn", "clipTooLong", "clipUnreadable", "clipVerifyFailed",
  "publishHidden", "uploadUnfinished", "uploadTypeMismatch", "publishDeleting", "publishFailed",
] as const satisfies readonly MessageKey[];

export type PublishError = (typeof publishErrors)[number];

const urlErrors = new Set<string>([...publishErrors, "deleteRetry", "deleteRefused", "deleteFailed"] satisfies MessageKey[]);

export function mediaUrlError(t: Translator, value: unknown) {
  if (typeof value !== "string" || !urlErrors.has(value)) return t("reloadTry");
  return t(value as MessageKey, { seconds: MAX_CLIP_SECONDS });
}
