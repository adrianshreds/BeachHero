"use server";

import { revalidatePath } from "next/cache";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import {
  accountState,
  finishAccountCleanup,
  prepareAccountCleanup,
  removeUploadStorage,
  sweepUnrecordedAccount,
} from "@/lib/media/owner-deletion-storage";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export type OwnerDeletionState = { ok: boolean; message: string | null; redirectTo?: string; accountDeleted?: boolean };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * TES-3: the owner permanently deletes their own upload that a moderator hid.
 * The stored original goes first (owner folder, then `hidden/`), and the media
 * record only after Storage confirms both are empty, so a failure leaves a
 * record to retry from instead of an unreachable file. Moderation audit rows
 * and reports are kept; they hold no media bytes.
 *
 * Only hidden media: ready, visible uploads keep their HERO-10 provenance lock.
 */
export async function deleteHiddenUploadAction(
  _prev: OwnerDeletionState,
  formData: FormData,
): Promise<OwnerDeletionState> {
  const { userId } = await requireRolesOrRedirect("signed-in-account", { nextPath: "/studio/media" });
  const mediaId = String(formData.get("media_id") ?? "").trim();
  if (!UUID_RE.test(mediaId)) return { ok: false, message: "This upload could not be identified." };
  if (String(formData.get("confirm") ?? "") !== "yes") {
    return { ok: false, message: "Confirm that you want to delete this upload permanently." };
  }

  const admin = createAdminClient();
  const { data: row, error } = await admin
    .from("media_assets")
    .select("id, photographer_id, storage_bucket, storage_path, moderation_status")
    .eq("id", mediaId)
    .eq("photographer_id", userId)
    .maybeSingle();
  if (error) return { ok: false, message: "Could not check this upload. Nothing was deleted. Try again." };
  if (!row) return { ok: false, message: "Upload not found for your account. It may already be deleted." };
  if (row.moderation_status !== "removed") {
    return { ok: false, message: "Only uploads hidden by moderation can be deleted here." };
  }

  if (!(await removeUploadStorage(row))) {
    return {
      ok: false,
      message: "Could not confirm the stored file was removed, so this upload stays listed. Try again.",
    };
  }

  const { data: deleted, error: deleteError } = await admin
    .from("media_assets")
    .delete()
    .eq("id", mediaId)
    .eq("photographer_id", userId)
    .eq("moderation_status", "removed")
    .select("id");
  if (deleteError || (deleted ?? []).length !== 1) {
    return {
      ok: false,
      message: "The stored file was removed, but the upload entry was not. Try again to finish.",
    };
  }
  revalidatePath("/studio/media");
  revalidatePath("/studio/drops");
  return { ok: true, message: "Upload deleted. Its stored file was removed." };
}

/**
 * Records that must outlive the account and reference it without a cascade.
 * Checked first so a blocked account gets a clear answer. Auth refuses the
 * deletion anyway when one of these appears after the check, and then nothing
 * is lost either: no file is touched before Auth confirms.
 *
 * moderation_reports clears its reporter on delete, but its provenance guard
 * (20261102150000) refuses that change, so Auth refuses the deletion.
 */
const RETAINED_REFERENCES: ReadonlyArray<readonly [table: string, column: string]> = [
  ["moderation_actions", "moderator_id"],
  ["moderation_reports", "reporter_id"],
  ["surfhero_monthly_standings", "surfer_id"],
  ["surfhero_month_closures", "closed_by"],
  ["surfhero_month_archive_entries", "surfer_id"],
  ["beachhero_connection_ledger", "surfer_id"],
  ["beachhero_connection_ledger", "photographer_id"],
  ["beachhero_month_archive_entries", "photographer_id"],
  ["identity_claims", "verified_by"],
  ["identity_claim_events", "actor_id"],
];

async function accountDeletionCheck(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
): Promise<"clear" | "blocked" | "unknown"> {
  const roles = await admin.from("user_roles").select("role").eq("user_id", userId);
  if (roles.error || !roles.data) return "unknown";
  if (roles.data.some((r) => r.role === "moderator")) return "blocked";
  for (const [table, column] of RETAINED_REFERENCES) {
    const { data, error } = await admin.from(table).select(column).eq(column, userId).limit(1);
    if (error || !data) return "unknown";
    if (data.length > 0) return "blocked";
  }
  // The account's own roles, sessions and session history cascade with it; only
  // references from other people's records must be kept.
  const others = [
    await admin.from("user_roles").select("user_id").eq("granted_by", userId).neq("user_id", userId).limit(1),
    await admin.from("surf_sessions").select("id").eq("reviewed_by", userId).neq("surfer_id", userId).limit(1),
    await admin
      .from("session_audit_events")
      .select("id, surf_sessions!inner(surfer_id)")
      .eq("actor_id", userId)
      .neq("surf_sessions.surfer_id", userId)
      .limit(1),
  ];
  for (const { data, error } of others) {
    if (error || !data) return "unknown";
    if (data.length > 0) return "blocked";
  }
  return "clear";
}

/**
 * TES-3: the signed-in person permanently deletes their own account. The Auth
 * user goes first, which cascades to the profile and media records. Stored
 * files are touched only once Auth says the account is gone: a deletion that
 * Auth refuses (for example a report filed after the check above) or that
 * cannot be confirmed keeps every file.
 *
 * The cleanup is recorded before Auth is asked (migration 20261201110000); if
 * that cannot be confirmed, nothing is deleted. Deleting the profile then adds
 * every media id it has at that moment in the same transaction (20261130110000),
 * so the sweep covers media created or hidden until then and survives this
 * request. If the sweep cannot confirm, the action says so and the record stays
 * due: there is no account left to retry from, so moderators finish it
 * (finishAccountCleanupsAction). The record of a refused deletion is kept, but
 * it is never due while the account exists.
 */
export async function deleteAccountAction(
  _prev: OwnerDeletionState | null,
  formData: FormData,
): Promise<OwnerDeletionState> {
  // Identity comes from the verified session only, never from the form.
  const { userId } = await requireRolesOrRedirect("signed-in-account", { nextPath: "/settings/security" });
  if (String(formData.get("confirmation") ?? "").trim() !== "DELETE") {
    return { ok: false, message: "Type DELETE to confirm." };
  }

  const admin = createAdminClient();
  const check = await accountDeletionCheck(admin, userId);
  if (check === "blocked") {
    return {
      ok: false,
      message: "This account has moderation or ranking records that must be kept, so it cannot be deleted here. Nothing was deleted.",
    };
  }
  // Recorded first: without a durable record Auth is not asked at all.
  const mediaIds = check === "clear" ? await prepareAccountCleanup(userId) : null;
  if (!mediaIds) {
    return { ok: false, message: "Could not check this account. Nothing was deleted. Try again." };
  }

  // A thrown or lost reply is an error here too: only Auth's own answer counts.
  const deletion = await admin.auth.admin.deleteUser(userId).catch(() => ({ error: true }));
  if (deletion.error) {
    // The deletion may have committed even though its reply failed.
    const state = await accountState(userId);
    if (state !== "gone") {
      return {
        ok: false,
        message:
          state === "exists"
            ? "Your account was not deleted and no files were removed. Try again."
            : "We could not confirm whether your account was deleted. No files were removed. Try again.",
      };
    }
  }

  // Swept from the recorded ids.
  const cleanup = await finishAccountCleanup(userId);
  // Something else removed the record: remove what this request still knows about.
  if (cleanup === "unrecorded") await sweepUnrecordedAccount(userId, mediaIds);
  if (cleanup !== "finished") {
    // Not signed out or revalidated here: either would re-render this page as
    // signed out and drop the message. The session has no account behind it.
    return {
      ok: false,
      accountDeleted: true,
      message:
        cleanup === "open"
          ? "Your account was deleted, but we could not confirm that the file cleanup finished. It is recorded for BeachHero moderators to finish. You can sign out now."
          : "Your account was deleted, but we could not confirm that every stored file was removed, or that the remaining cleanup was recorded. You can sign out now.",
    };
  }
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
  revalidatePath("/", "layout");
  return { ok: true, message: "Account deleted. Your stored files were removed.", redirectTo: "/" };
}
