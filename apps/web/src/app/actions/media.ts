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
import { createClient } from "@/lib/supabase/server";

export type DraftInput = {
  id: string;
  beachId: string;
  capturedOn: string;
  contentType: string;
  size: number;
  caption?: string;
};

export type DraftResult =
  | { ok: true; path: string; status: "draft" | "published" }
  | { ok: false; error: string };

export async function createDraftAction(input: DraftInput): Promise<DraftResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Sign in again to upload." };

  if (!isUuid(input.id)) return { ok: false, error: "Something went wrong. Reload and try again." };
  if (!isBeachId(input.beachId)) return { ok: false, error: "Choose a beach." };
  const capturedOn = parseCaptureDate(input.capturedOn);
  if (!capturedOn) return { ok: false, error: "Choose the date you shot this. It can't be in the future." };
  const check = checkUpload({ type: input.contentType, size: input.size });
  if (!check.ok) return { ok: false, error: check.message };

  const path = storagePathFor(user.id, input.id, check.ext);
  const { error } = await supabase.from("media").insert({
    id: input.id,
    beach_id: input.beachId,
    captured_on: capturedOn,
    kind: check.kind,
    content_type: input.contentType,
    storage_path: path,
    caption: normalizeCaption(input.caption),
  });

  if (error) {
    // Retry of the same upload: the draft already exists and is ours.
    if (error.code === "23505") {
      const { data: existing } = await supabase
        .from("media")
        .select("storage_path, status")
        .eq("id", input.id)
        .maybeSingle();
      if (existing && existing.storage_path === path && existing.status !== "hidden") {
        return { ok: true, path, status: existing.status as "draft" | "published" };
      }
    }
    if (error.code === "23503") return { ok: false, error: "Choose a beach from the list." };
    return { ok: false, error: "Could not start the upload. Try again." };
  }
  return { ok: true, path, status: "draft" };
}

export type PublishResult =
  | { ok: true; result: "published" | "already_published" }
  | { ok: false; error: string };

export async function publishAction(id: string): Promise<PublishResult> {
  if (!isUuid(id)) return { ok: false, error: "Unknown upload." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("publish_media", { p_media_id: id });
  if (error) {
    if (error.code === "42501") return { ok: false, error: "This item was hidden by a moderator and can't be published." };
    if (error.code === "P0002") return { ok: false, error: "The upload isn't finished yet. Try again." };
    if (error.code === "22023") return { ok: false, error: "The uploaded file type doesn't match. Upload it again." };
    return { ok: false, error: "Could not publish. Try again." };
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
  const supabase = await createClient();
  await supabase.from("media").update({ caption: normalizeCaption(formData.get("caption")) }).eq("id", id);
  revalidatePath(`/media/${id}`);
  redirect(`/media/${id}`);
}

export async function deleteMediaAction(formData: FormData): Promise<void> {
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect("/me");
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: row } = await supabase
    .from("media")
    .select("storage_path")
    .eq("id", id)
    .eq("owner_id", user.id)
    .maybeSingle();
  if (!row) redirect("/me?error=" + encodeURIComponent("That item can't be deleted."));

  // Row first (RLS refuses hidden media), then the bytes.
  const { data: deleted } = await supabase.from("media").delete().eq("id", id).select("id");
  if (!deleted || deleted.length === 0) {
    redirect("/me?error=" + encodeURIComponent("That item can't be deleted."));
  }
  await supabase.storage.from("media").remove([row.storage_path]);
  revalidatePath("/me");
  redirect("/me?deleted=1");
}
