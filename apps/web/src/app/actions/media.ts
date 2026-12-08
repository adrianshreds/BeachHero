"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  checkUpload,
  isBeachId,
  isUuid,
  normalizeCaption,
  parseCaptureDate,
  storagePathFor,
} from "@/lib/media/rules";
import { deleteMediaFlow, DELETE_RETRY } from "@/lib/media/delete";
import { createClient } from "@/lib/db/server";
import { mediaRoom, mediaStore } from "@/lib/storage";
import { currentAccount } from "@/lib/better-auth/viewer";
import type { MessageKey } from "@/lib/i18n/messages";
import type { PublishError } from "@/lib/media/errors";
import { preparePublication } from "@/lib/media/prepare-publication";

export type DraftInput = {
  id: string;
  beachId: string;
  capturedOn: string;
  contentType: string;
  size: number;
  caption?: string;
};

export type DraftResult =
  // earlierDetails: a retry found the item already published with other details, which were kept.
  | { ok: true; path: string; status: "draft" | "published"; earlierDetails?: boolean }
  | { ok: false; error: MessageKey };

export async function createDraftAction(input: DraftInput): Promise<DraftResult> {
  const db = await createClient();
  const user = await currentAccount();
  if (!user) return { ok: false, error: "uploadSignIn" };

  if (!isUuid(input.id)) return { ok: false, error: "reloadTry" };
  if (!isBeachId(input.beachId)) return { ok: false, error: "uploadChooseBeach" };
  const capturedOn = parseCaptureDate(input.capturedOn);
  if (!capturedOn) return { ok: false, error: "uploadDateInvalid" };
  const check = checkUpload({ type: input.contentType, size: input.size });
  if (!check.ok) return { ok: false, error: check.message };

  const path = storagePathFor(user.id, input.id, check.ext);
  const caption = normalizeCaption(input.caption);
  // No new draft while the disk is short; a retry of an existing draft is answered below.
  const room = await mediaRoom(input.size);
  const { error } = room.ok
    ? await db.query(
      `insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path, caption)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [input.id, input.beachId, capturedOn, check.kind, input.contentType, path, caption])
    : { error: { code: "NO_ROOM" } };

  if (error) {
    // Retry of the same upload: the draft already exists and is ours.
    if (error.code === "23505" || error.code === "53400" || error.code === "NO_ROOM") {
      const { data: existing } = await db
        .rpc("own_media_upload", { p_media_id: input.id })
        .maybeSingle<{ storage_path: string; status: string; deleting_at: string | null }>();
      if (
        existing &&
        existing.storage_path === path &&
        existing.status !== "hidden" &&
        existing.deleting_at === null
      ) {
        // The owner may have corrected the beach, date or caption before Try again: those details
        // win on a draft. A published item keeps what it was published with, and the owner is told.
        const applied = await db.rpc("update_own_draft_details", {
          p_media_id: input.id, p_beach_id: input.beachId, p_captured_on: capturedOn, p_caption: caption,
        });
        if (applied.error) {
          if (applied.error.code === "23503") return { ok: false, error: "beachFromList" };
          if (applied.error.code === "22023") return { ok: false, error: "uploadDateInvalid" };
          if (applied.error.code === "28000") return { ok: false, error: "uploadSignIn" };
          return { ok: false, error: "uploadStartFailed" };
        }
        if (applied.data === "updated") return { ok: true, path, status: "draft" };
        if (applied.data === "unchanged") return { ok: true, path, status: "published" };
        if (applied.data === "published") return { ok: true, path, status: "published", earlierDetails: true };
        if (applied.data === "deleting") return { ok: false, error: "publishDeleting" };
        if (applied.data === "hidden") return { ok: false, error: "publishHidden" };
      }
    }
    if (error.code === "NO_ROOM") return { ok: false, error: "uploadNoRoom" };
    if (error.code === "53400") return { ok: false, error: "uploadDraftLimit" };
    if (error.code === "23503") return { ok: false, error: "beachFromList" };
    return { ok: false, error: "uploadStartFailed" };
  }
  return { ok: true, path, status: "draft" };
}

export type PublishResult =
  | { ok: true; result: "published" | "already_published" }
  | { ok: false; error: PublishError };

export async function publishAction(id: string): Promise<PublishResult> {
  if (!isUuid(id)) return { ok: false, error: "uploadUnknown" };
  // Signed out, the guest's database refusal would read as a moderator's hide.
  if (!await currentAccount()) return { ok: false, error: "publishSignIn" };
  const db = await createClient();
  let { data, error } = await db.rpc("publish_media", { p_media_id: id });
  if (error?.code === "BH001") {
    const account = await currentAccount();
    if (!account) return { ok: false, error: "publishSignIn" };
    const result = await preparePublication(account.id, id);
    if (result === "too_long") return { ok: false, error: "clipTooLong" };
    if (result === "unreadable") return { ok: false, error: "clipUnreadable" };
    if (result === "photo_unreadable") return { ok: false, error: "photoPublishUnreadable" };
    if (result === "photo_resolution") return { ok: false, error: "photoPublishResolution" };
    if (result === "rate_limited") return { ok: false, error: "publishRateLimited" };
    if (result === "temporary") return { ok: false, error: "publicCopyRetry" };
    data = result;
    error = null;
  }
  if (error) {
    if (error.code === "28000") return { ok: false, error: "publishSignIn" };
    if (error.code === "42501") return { ok: false, error: "publishHidden" };
    if (error.code === "P0002") return { ok: false, error: "uploadUnfinished" };
    if (error.code === "BH002") return { ok: false, error: "storedUploadSize" };
    if (error.code === "22023") return { ok: false, error: "uploadTypeMismatch" };
    if (error.code === "55000") return { ok: false, error: "publishDeleting" };
    return { ok: false, error: "publishFailed" };
  }
  revalidatePath("/me");
  return { ok: true, result: data as "published" | "already_published" };
}

export async function publishFormAction(formData: FormData): Promise<void> {
  const id = String(formData.get("id") ?? "");
  const result = await publishAction(id);
  redirect(result.ok ? `/media/${id}` : `/me?error=${encodeURIComponent(result.error)}`);
}

export async function updateCaptionAction(formData: FormData): Promise<void> {
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect("/me");
  const db = await createClient();
  await db.query("update public.media set caption = $1 where id = $2", [normalizeCaption(formData.get("caption")), id]);
  revalidatePath(`/media/${id}`);
  redirect(`/media/${id}`);
}

export async function deleteMediaAction(formData: FormData): Promise<void> {
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect("/me");
  const db = await createClient();
  const user = await currentAccount();
  if (!user) redirect("/login");

  // Works for drafts, published and moderator-hidden items alike. The
  // moderation audit keeps its own copy of the media and owner ids.
  const outcome = await deleteMediaFlow({ rpc: (fn, args) => db.rpc(fn, args), store: mediaStore() }, id);
  revalidatePath("/me");
  revalidatePath(`/media/${id}`);
  if (!outcome.ok) {
    // Nothing was started: back to the list. Otherwise the item page shows
    // the pending deletion with a Finish deleting button.
    if (outcome.stage === "begin" && outcome.error !== DELETE_RETRY) {
      redirect(`/me?error=${encodeURIComponent(outcome.error)}`);
    }
    redirect(`/media/${id}?error=${encodeURIComponent(outcome.error)}`);
  }
  redirect("/me?deleted=1");
}
