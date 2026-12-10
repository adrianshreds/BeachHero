import type { Translator } from "../i18n/messages.ts";

/** The canonical English reasons stored in the database (the audit log keeps the stored text). */
export const HIDE_REASON_NOT_SURF = "Not surfing related.";
export const UNHIDE_REASON_DEFAULT = "Reviewed: false flag.";
export const REASON_MIN = 3;
export const REASON_MAX = 500;

/** A stored hide reason for display: the standard automated reason in the reader's language, and any
 *  other reason exactly as a moderator wrote it (rendered as text, never as markup). */
export function displayHiddenReason(t: Translator, reason: string): string {
  return reason.trim() === HIDE_REASON_NOT_SURF ? t("hiddenReasonNotSurf") : reason;
}

/** "This capture is hidden: <reason>", or the sentence without a reason. */
export function hiddenNotice(t: Translator, reason: string | null | undefined): string {
  return reason ? t("hiddenWithReason", { reason: displayHiddenReason(t, reason) }) : t("hiddenNoReason");
}

/** Whether `reason` (after trimming) is an acceptable custom reason. */
export function validReason(reason: string): boolean {
  const length = [...reason.trim()].length;
  return length >= REASON_MIN && length <= REASON_MAX;
}
