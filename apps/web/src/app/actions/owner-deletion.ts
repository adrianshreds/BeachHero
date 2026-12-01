"use server";

import { revalidatePath } from "next/cache";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import {
  accountCleanupAvailable,
  accountIsGone,
  finishAccountCleanup,
  ownedMediaIds,
  removeAccountStorage,
  removeUploadStorage,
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
 * Checked before any file is touched so a blocked account loses nothing.
 *
 * moderation_reports clears its reporter on delete, but its provenance guard
 * (20261102150000) refuses that change, so Auth would refuse the deletion after
 * the files were gone.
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
 * TES-3: the signed-in person permanently deletes their own account. Their
 * stored files, including hidden originals, are removed and confirmed first;
 * then the Auth user, which cascades to the profile and media records. If
 * Storage cannot confirm, the account stays and the same action retries.
 *
 * Deleting the profile also records every media id it has at that moment
 * (migration 20261130110000), so the final sweep covers media created or hidden
 * after the first one, and survives this request. If that sweep cannot confirm,
 * the action reports it and the record stays due: there is no account left to
 * retry from, so moderators finish it (finishAccountCleanupsAction). It only
 * promises that when the record was actually read.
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
  const ready = check === "clear" && (await accountCleanupAvailable());
  const mediaIds = ready ? await ownedMediaIds(userId) : null;
  if (!mediaIds) {
    return { ok: false, message: "Could not check this account. Nothing was deleted. Try again." };
  }

  if (!(await removeAccountStorage(userId, mediaIds))) {
    return {
      ok: false,
      message: "Could not confirm all stored files were removed, so your account was kept. Some files may already be gone. Try again.",
    };
  }

  const { error } = await admin.auth.admin.deleteUser(userId);
  if (error) {
    // The deletion may have committed even though its reply failed.
    if (!(await accountIsGone(userId))) {
      return {
        ok: false,
        message: "Your stored files were removed, but the account deletion was not confirmed. Try again to finish.",
      };
    }
  }

  // Anything that landed between the sweep and the deletion (an upload or a
  // hide in flight) is cleared now, from the ids recorded with the deletion.
  const cleanup = await finishAccountCleanup(userId, mediaIds);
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
