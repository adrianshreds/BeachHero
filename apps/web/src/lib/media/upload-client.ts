import {
  finalizeMediaUploadAction,
  markMediaUploadFailedAction,
  prepareMediaUploadAction,
  requestMediaPublicationAction,
} from "@/app/actions/studio";
import { validateMediaFile } from "@/lib/media/upload-rules";
import { createClient } from "@/lib/supabase/client";

export type UploadClientInput = {
  file: File;
  beachId: string;
  surfDropId?: string | null;
  captureTakenLocal: string;
  captureLocalDate: string;
  submitForPublic?: boolean;
};

export type UploadClientResult =
  | { ok: true; mediaId: string }
  | { ok: false; message: string };

/**
 * Browser upload pipeline shared by single and bulk flows.
 * Failures are isolated per file; callers decide retry UX.
 */
export async function uploadPrivateMediaFile(
  input: UploadClientInput,
): Promise<UploadClientResult> {
  const validated = validateMediaFile({
    mimeType: input.file.type,
    sizeBytes: input.file.size,
    fileName: input.file.name,
  });
  if (!validated.ok) {
    return { ok: false, message: validated.message };
  }

  const prepared = await prepareMediaUploadAction({
    beachId: input.beachId,
    surfDropId: input.surfDropId ?? null,
    mimeType: input.file.type,
    sizeBytes: input.file.size,
    captureTakenLocal: input.captureTakenLocal,
    captureLocalDate: input.captureLocalDate,
    intendedVisibility: input.submitForPublic ? "public" : "private",
  });
  if (!prepared.ok || !prepared.mediaId || !prepared.storagePath) {
    return {
      ok: false,
      message: prepared.message ?? "Could not prepare upload.",
    };
  }

  const supabase = createClient();
  const { error: uploadError } = await supabase.storage
    .from(prepared.storageBucket ?? "media-private")
    .upload(prepared.storagePath, input.file, {
      upsert: false,
      contentType: validated.mime,
      cacheControl: "3600",
    });

  if (uploadError) {
    await markMediaUploadFailedAction(prepared.mediaId);
    return {
      ok: false,
      message: uploadError.message || "Storage upload failed.",
    };
  }

  const finalized = await finalizeMediaUploadAction({
    mediaId: prepared.mediaId,
  });
  if (!finalized.ok) {
    return {
      ok: false,
      message: finalized.message ?? "Could not finalize upload.",
    };
  }

  if (input.submitForPublic) {
    await requestMediaPublicationAction(prepared.mediaId);
  }

  return { ok: true, mediaId: prepared.mediaId };
}
