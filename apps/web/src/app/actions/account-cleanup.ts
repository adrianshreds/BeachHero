"use server";

import { revalidatePath } from "next/cache";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { dueAccountCleanups, finishAccountCleanup } from "@/lib/media/owner-deletion-storage";

export type AccountCleanupState = { ok: boolean; message: string | null };

/**
 * TES-3: a moderator finishes the file cleanup of accounts that are already
 * deleted. Takes no target: it only works through the records the deletions
 * wrote, and never touches an account that still exists. Safe to repeat.
 */
export async function finishAccountCleanupsAction(): Promise<AccountCleanupState> {
  await requireRolesOrRedirect(["moderator"], { nextPath: "/mod/account-cleanup" });
  const due = await dueAccountCleanups();
  if (!due) return { ok: false, message: "Could not read the cleanup list. Nothing was changed. Try again." };

  // Everything on the list is attempted in one run, so a record that cannot be
  // updated never holds back another. Random order, so a run that is cut short
  // does not keep stopping at the same records.
  for (let i = due.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [due[i], due[j]] = [due[j], due[i]];
  }
  let failed = 0;
  for (const userId of due) {
    if ((await finishAccountCleanup(userId)) !== "finished") failed += 1;
  }
  revalidatePath("/mod/account-cleanup");
  if (failed > 0) {
    return {
      ok: false,
      message: `Could not confirm file removal for ${failed} of ${due.length} deleted accounts. They stay listed. Try again.`,
    };
  }
  if (due.length === 0) return { ok: true, message: "No cleanup is due." };
  // The list is capped: do not imply that anything beyond it is done.
  const remaining = await dueAccountCleanups();
  return {
    ok: true,
    message:
      remaining?.length === 0
        ? "Files of deleted accounts are confirmed removed."
        : `Confirmed for ${due.length} deleted accounts. More may be due: run it again.`,
  };
}
