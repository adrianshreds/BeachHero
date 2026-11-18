import {
  finalizeMediaUploadAction,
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
  savedMediaId?: string;
  /** With `savedMediaId`: the stored object still needs finalizing (no re-upload). */
  resumeFrom?: "finalize";
  /** Truthful stage hints for UI copy. Not byte progress; not server verification. */
  onStage?: (stage: UploadStage) => void;
};

export type UploadStage = "checking" | "uploading" | "finalizing" | "publishing";

export type UploadClientResult =
  | {
      ok: true;
      mediaId: string;
      publication?: "published" | "private";
      /**
       * With `publication: "published"`: the server found the video already
       * public before this request and sent nothing. It was published earlier.
       */
      alreadyPublic?: true;
    }
  | {
      ok: false;
      message: string;
      /**
       * Definite server refusal (HERO-43): the stored video bytes measured over
       * 20 seconds or unmeasurable. Retrying the same saved file or re-uploading
       * the same file cannot succeed, so callers end retries and ask for a
       * replacement file. With `stage: "publication"` the server first confirmed
       * the video is not public, so any earlier publication uncertainty is over.
       */
      refusal?: "video_duration";
      /**
       * Definite (HERO-80): the server's stored-video duration check stopped
       * before finalization or publication took effect, so nothing changed and
       * any earlier uncertainty for this stage is over (the server had read the
       * file as still uploading, or confirmed it is not public). The same saved
       * file can be retried without uploading it again.
       */
      stopped?: "duration_verification";
      stage?: "validation" | "upload" | "finalize" | "publication";
      mediaId?: string;
      /**
       * With `stage: "upload"`: the Storage upload threw or returned an error, so whether any bytes
       * arrived is unknown. The reserved `mediaId` is kept for observation only;
       * it is never safe to finalize, publish or re-upload it automatically.
       */
      transfer?: "unknown";
      /**
       * `unknown`: no trustworthy outcome — thrown, or a returned failure the action
       * cannot classify (refusals and RPC/fetch errors share one shape); it may be public.
       * `not_confirmed`: publication was not confirmed. With `refusal`, the server
       * confirmed the video is not public, measured it and sent no publication request.
       * `not_requested`: publish is unchecked, so no publication request was sent;
       * the saved file's existing status is unchanged (and possibly still unknown).
       */
      publication?: "not_confirmed" | "unknown" | "not_requested";
      /**
       * `unknown`: no trustworthy outcome — thrown, or a returned failure the
       * action cannot classify (it uses one shape for refusals and RPC transport
       * errors). `rejected`: the server's typed HERO-43 refusal after measuring
       * the stored video bytes (over 20 seconds or unmeasurable); never ready.
       * `not_finalized`: with `stopped`, the server read the file as still
       * uploading and stopped before finalizing it; it is saved but not ready.
       */
      finalization?: "rejected" | "unknown" | "not_finalized";
    };

/**
 * Local preflight only, not authoritative verification: a modified client can
 * bypass this. Never send this duration as trusted server evidence.
 */
export function checkLocalVideoDuration(file: File): Promise<string | null> {
  const unreadable = "This browser could not verify the video's duration. The browser may not support its encoding, or the file may be damaged or have missing duration metadata. Check the clip and try another browser or export a new MP4/MOV of 20 seconds or less. The file extension does not guarantee compatibility.";
  return new Promise((resolve) => {
    let video: HTMLVideoElement | undefined;
    let url: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = (message: string | null) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (video) {
        video.onloadedmetadata = null;
        video.onerror = null;
        video.removeAttribute("src");
        video.load();
      }
      if (url !== undefined) URL.revokeObjectURL(url);
      resolve(message);
    };
    try {
      video = document.createElement("video");
      video.preload = "metadata";
      video.muted = true;
      video.onloadedmetadata = () => {
        const seconds = video!.duration;
        finish(
          !Number.isFinite(seconds) || seconds <= 0 ? unreadable
            : seconds > 20 ? "Videos must be 20 seconds or less. Trim this clip before uploading; BeachHero does not trim videos automatically."
              : null,
        );
      };
      video.onerror = () => finish(unreadable);
      timer = setTimeout(() => finish(unreadable), 10_000);
      url = URL.createObjectURL(file);
      video.src = url;
    } catch {
      finish(unreadable);
    }
  });
}

/** HERO-80 typed stop: state what is definite, then the server's reason, then the no-re-upload retry. */
function verificationStoppedMessage(state: string, serverMessage: string | undefined): string {
  const reason =
    serverMessage?.trim() ||
    "BeachHero could not confirm this video's stored length, so nothing changed. Try again in a moment.";
  const retry = /will not be uploaded again/.test(reason)
    ? ""
    : " Retrying uses the same saved file; it will not be uploaded again.";
  return `${state} ${reason}${retry}`;
}

function publicationUnknown(mediaId: string, detail: string): UploadClientResult {
  return {
    ok: false,
    stage: "publication",
    mediaId,
    publication: "unknown",
    message: `Publication outcome unknown (${detail}). This media may already be public. Retry publication for the same saved media; it will not be uploaded again.`,
  };
}

async function publishSaved(mediaId: string, onStage?: UploadClientInput["onStage"]): Promise<UploadClientResult> {
  onStage?.("publishing");
  try {
    const result = await requestMediaPublicationAction(mediaId);
    // Typed refusal: the server measured the stored video before publishing and
    // sent no publication request, so this is definite, not an unknown outcome.
    if (!result.ok && result.rejection === "video_duration") {
      return {
        ok: false,
        stage: "publication",
        mediaId,
        publication: "not_confirmed",
        refusal: "video_duration",
        message: result.message ?? "Not published. This video is longer than 20 seconds or its length could not be confirmed, so it stays private.",
      };
    }
    // Typed stop (HERO-80): the server confirmed the video is not public, then
    // its duration check stopped before any publication took effect.
    if (!result.ok && result.stopped === "duration_verification") {
      return {
        ok: false,
        stage: "publication",
        mediaId,
        publication: "not_confirmed",
        stopped: "duration_verification",
        message: verificationStoppedMessage("Saved privately and not published.", result.message),
      };
    }
    // The action returns one `{ ok: false, message }` shape for refusals and for
    // RPC/fetch errors; without a typed discriminator it may already be public.
    if (!result.ok) return publicationUnknown(mediaId, result.message ?? "no reason returned");
    return result.alreadyPublic
      ? { ok: true, mediaId, publication: "published", alreadyPublic: true }
      : { ok: true, mediaId, publication: "published" };
  } catch {
    return publicationUnknown(mediaId, "no response");
  }
}

/**
 * Browser upload pipeline shared by single and bulk flows.
 * Failures are isolated per file; callers decide retry UX.
 */
async function finalizeSaved(input: UploadClientInput, mediaId: string): Promise<UploadClientResult> {
  input.onStage?.("finalizing");
  const unconfirmed = (detail: string): UploadClientResult => ({
    ok: false,
    stage: "finalize",
    finalization: "unknown",
    mediaId,
    message: `Finalization outcome unknown (${detail}). The file is stored, but it may or may not have been finalized, and this page cannot confirm which. Retrying finalizes the same file without uploading it again.`,
  });
  try {
    const finalized = await finalizeMediaUploadAction({ mediaId });
    // Typed refusal (HERO-43): the server measured the stored video and it is
    // over 20 seconds or unmeasurable. It was never made ready, and retrying
    // the same stored file cannot change that, so it is not offered as a retry.
    if (!finalized.ok && finalized.rejection === "video_duration") {
      return {
        ok: false,
        stage: "validation",
        finalization: "rejected",
        refusal: "video_duration",
        message: finalized.message ?? "Videos must be 20 seconds or less.",
      };
    }
    // Typed stop (HERO-80): the file was still uploading and the server stopped
    // before finalizing it, so this is a definite "not finalized", not unknown.
    if (!finalized.ok && finalized.stopped === "duration_verification") {
      return {
        ok: false,
        stage: "finalize",
        finalization: "not_finalized",
        stopped: "duration_verification",
        mediaId,
        message: verificationStoppedMessage("Saved privately but not ready yet.", finalized.message),
      };
    }
    // finalizeMediaUploadAction returns the same `{ ok: false, message }` shape
    // for refusals and for RPC/transport errors, so a returned failure is not a
    // trustworthy "not finalized". An "Only uploading media can be finalized"
    // refusal may follow a lost success; it is never read as success either.
    if (!finalized.ok) return unconfirmed(finalized.message ?? "no reason returned");
  } catch {
    return unconfirmed("no response");
  }
  if (input.submitForPublic) return publishSaved(mediaId, input.onStage);
  return { ok: true, mediaId, publication: "private" };
}

export async function uploadPrivateMediaFile(
  input: UploadClientInput,
): Promise<UploadClientResult> {
  if (input.savedMediaId) {
    if (input.resumeFrom === "finalize") return finalizeSaved(input, input.savedMediaId);
    // Publication needs affirmative current intent; an earlier checked box is not consent.
    if (input.submitForPublic !== true) {
      return {
        ok: false,
        stage: "publication",
        mediaId: input.savedMediaId,
        publication: "not_requested",
        message:
          "Publication not requested: “Publish publicly” is unchecked, so nothing was sent. This saved file's earlier publication status is unchanged, and unchecking does not withdraw media that may already be public. If you can find it in your Media library (100 most recent uploads, no media ids shown), its controls show and change its publication.",
      };
    }
    return publishSaved(input.savedMediaId, input.onStage);
  }
  input.onStage?.("checking");
  const validated = validateMediaFile({
    mimeType: input.file.type,
    sizeBytes: input.file.size,
    fileName: input.file.name,
  });
  if (!validated.ok) {
    return { ok: false, stage: "validation", message: validated.message };
  }
  if (validated.mediaType === "video") {
    const durationError = await checkLocalVideoDuration(input.file);
    if (durationError) return { ok: false, stage: "validation", message: durationError };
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

  input.onStage?.("uploading");
  const supabase = createClient();
  let uploadError: { message?: string } | null;
  try {
    ({ error: uploadError } = await supabase.storage
      .from(prepared.storageBucket ?? "media-private")
      .upload(prepared.storagePath, input.file, {
        upsert: false,
        contentType: validated.mime,
        cacheControl: "3600",
      }));
  } catch {
    // No response: the transfer may or may not have reached Storage. Keep the
    // reserved id, but never mark it failed, finalize, publish or re-upload it.
    return {
      ok: false,
      stage: "upload",
      transfer: "unknown",
      mediaId: prepared.mediaId,
      message:
        "Upload outcome unknown: no response came back from the file transfer, so this page cannot tell whether the file arrived. Nothing further was sent for this upload.",
    };
  }

  if (uploadError) {
    // A returned error alone does not prove that no bytes reached Storage.
    // Without proved non-acceptance, preserve the reservation for observation
    // rather than risk destructive cleanup or a duplicate transfer on retry.
    return {
      ok: false,
      stage: "upload",
      transfer: "unknown",
      mediaId: prepared.mediaId,
      message:
        "Upload outcome unknown: the file transfer returned an error, so this page cannot tell whether the file arrived. Nothing further was sent for this upload.",
    };
  }

  return finalizeSaved(input, prepared.mediaId);
}
