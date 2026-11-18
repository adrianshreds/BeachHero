"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { OFFLINE_SUBMIT_MESSAGE, UNCONFIRMED_SUBMIT_MESSAGE, useSubmissionLock } from "@/components/use-reliable-submit";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { uploadPrivateMediaFile, type UploadClientResult, type UploadStage } from "@/lib/media/upload-client";
import {
  MEDIA_ALLOWED_MIME,
  MEDIA_MAX_BYTES,
  validateMediaFile,
} from "@/lib/media/upload-rules";
import {
  captureDateEdited,
  captureDateForBeach,
  checkCaptureFactsShape,
  initialCaptureDate,
  type CaptureDateDefault,
} from "@/lib/media/capture-time";
import { createDefaultUploadStatusChecker, UploadStatusCheck } from "./upload-status-check";

export type BeachOption = {
  id: string;
  name: string;
  timezone: string;
};

type SingleUploadFormProps = {
  beaches: BeachOption[];
  surfDropId?: string;
  defaultBeachId?: string;
  defaultCaptureDate?: string;
  defaultCaptureTime?: string;
};

type Phase = "idle" | "validating" | "uploading" | "done" | "error";

const FILE_INPUT_ID = "single-upload-file";
const FILE_HELP_ID = "single-upload-file-help";
const ERROR_ID = "single-upload-error";

type UploadFailure = Extract<UploadClientResult, { ok: false }>;

/**
 * A reserved media id that must be retried in place (never re-uploaded).
 * `uncertain` is sticky: once an acknowledgement was lost, a later refusal
 * (e.g. "Only uploading media can be finalized") proves neither outcome, so
 * only a confirmed success clears it. Reconciling against the server's actual
 * state is a separate backend gate and is not attempted here.
 */
export type SavedUploadState = {
  mediaId: string;
  /**
   * `upload`: the transfer outcome is unknown (or no explicit saved stage was
   * reported). Observation only: never finalized, published or re-uploaded.
   */
  stage: "upload" | "finalize" | "publication";
  uncertain: boolean;
};

export function nextSavedUploadState(
  previous: SavedUploadState | undefined,
  result: UploadFailure,
): SavedUploadState | undefined {
  // A validation refusal is definite, and so is the server's HERO-43 stored
  // video duration refusal at either stage: nothing is saved for retry. At the
  // publication stage the server confirmed the video is not public first, so
  // any earlier "may already be public" uncertainty ends here too.
  if (result.stage === "validation" || result.refusal === "video_duration") return undefined;
  const mediaId = result.mediaId ?? previous?.mediaId;
  if (!mediaId) return undefined;
  const sameAsPrevious = previous !== undefined && previous.mediaId === mediaId;
  // Unknown transfer is sticky for its id, and a missing stage never implies
  // saved bytes: without an explicit or earlier saved stage, nothing is retryable.
  if (result.stage === "upload" || (sameAsPrevious && previous.stage === "upload")) {
    return { mediaId, stage: "upload", uncertain: true };
  }
  const stage =
    result.stage === "finalize" || result.stage === "publication"
      ? result.stage
      : sameAsPrevious ? previous.stage : "upload";
  if (stage === "upload") return { mediaId, stage, uncertain: true };
  // HERO-80: a typed stop is definite (not finalized / not public) for this
  // stage, so it ends uncertainty carried from an earlier lost acknowledgement.
  if (result.stopped === "duration_verification") return { mediaId, stage, uncertain: false };
  const carried = sameAsPrevious && previous.stage === stage && previous.uncertain;
  const lost = stage === "finalize" ? result.finalization === "unknown" : result.publication === "unknown";
  return { mediaId, stage, uncertain: lost || carried };
}

/**
 * Identity of a refused file for this page session: re-choosing or re-adding
 * the same clip must not upload it again. A trimmed or re-exported clip has a
 * different size or modification time, so it is accepted as a replacement.
 */
export function refusedFileKey(file: { name: string; size: number; type: string; lastModified?: number }): string {
  return [file.name, file.size, file.type, file.lastModified ?? ""].join("|");
}

export const SAME_REFUSED_FILE_MESSAGE =
  "BeachHero already refused this exact clip because its stored length is over 20 seconds or could not be confirmed, so it was not uploaded again. Choose a trimmed or re-exported clip of 20 seconds or less.";

/** Copy after a definite HERO-43 duration refusal: no retry, ask for a replacement. */
export function durationRefusalMessage(result: UploadFailure): string {
  return `${result.message} This file will not be retried or uploaded again from here. Choose a clip of 20 seconds or less to upload it as a new file.`;
}

/** Copy for a saved-but-incomplete upload. Never claims visibility from an error. */
export function savedUploadMessage(state: SavedUploadState, result: UploadFailure): string {
  if (state.stage === "upload") {
    return `Upload outcome unknown for media id ${state.mediaId}: this page cannot tell whether the file arrived, and it will not send anything more for this upload. Check status only reads the current record. To upload, choose a new file; that starts a separate upload.`;
  }
  if (state.stage === "publication") {
    if (state.uncertain) {
      return (
        "File saved. Publication status unknown: it may already be public, and this page cannot confirm which. Retry publication for the same saved file (no re-upload)." +
        (result.publication === "unknown" ? "" : ` Latest attempt: ${result.message}`)
      );
    }
    if (result.stopped === "duration_verification") return result.message;
    return `File saved; publication not confirmed. ${result.message}`;
  }
  if (state.uncertain) {
    return `File stored, but finalization status is unknown and cannot be confirmed here (no backend reconciliation is available yet). It may already have completed. A retry finalizes the same file without uploading it again. Latest attempt: ${result.message}`;
  }
  return result.message;
}

type UnresolvedUpload = SavedUploadState & { fileName: string };

const UNRESOLVED_HEADING_ID = "single-upload-unresolved-heading";

function unresolvedStatusText(entry: UnresolvedUpload): string {
  if (entry.stage === "upload") return "Upload outcome unknown.";
  if (entry.stage === "publication") {
    return entry.uncertain
      ? "Publication status unknown: it may already be public."
      : "Publication was not confirmed.";
  }
  return entry.uncertain
    ? "Finalization status unknown."
    : "Finalization was not confirmed.";
}

/** Copy is stage-based only: no byte percentage is available or claimed. */
function stageText(stage: UploadStage | null, saved: SavedUploadState["stage"] | undefined) {
  if (stage === "publishing") return "File saved; publication pending…";
  if (stage === "finalizing") return "File stored privately; finalizing…";
  if (stage === "uploading") return "Uploading to private Storage…";
  if (saved === "publication") return "Retrying publication for the saved media; no re-upload…";
  if (saved === "finalize") return "Retrying finalization for the stored file; no re-upload…";
  return "Checking the file, then uploading to private Storage if valid…";
}

export function SingleUploadForm({
  beaches,
  surfDropId,
  defaultBeachId,
  defaultCaptureDate,
  defaultCaptureTime,
}: SingleUploadFormProps) {
  const router = useRouter();
  const lock = useSubmissionLock();
  const [pending, startTransition] = useTransition();
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [lastMediaId, setLastMediaId] = useState<string | null>(null);
  const [retryFile, setRetryFile] = useState<File | null>(null);
  const [saved, setSaved] = useState<SavedUploadState | undefined>();
  const savedMediaId = saved?.mediaId;
  const savedStage = saved?.stage;
  const [stage, setStage] = useState<UploadStage | null>(null);
  // Synchronous guard: a file chosen while an upload is in flight must not be
  // paired with that upload's saved id when it settles.
  const busyRef = useRef(false);
  // Synchronous: set when a transfer's outcome is unknown, cleared only by a new
  // file selection. Blocks replay through current and stale submit handlers.
  const unknownTransferRef = useRef<string | null>(null);
  // Synchronous: set after the server's definite duration refusal, cleared only
  // by a new file selection. The refused file stays in the input, so without
  // this a stale or repeated submit would upload the same file again.
  const refusedRef = useRef(false);
  const [refused, setRefused] = useState(false);
  // Every file the server refused in this page session, by refusedFileKey.
  const refusedFilesRef = useRef<Set<string>>(new Set());
  // Selection generation: a submit handler captured before the latest file
  // selection is stale and must never send (it may close over an older saved id).
  const [selectionGeneration, setSelectionGeneration] = useState(0);
  const selectionGenerationRef = useRef(0);
  const [fileError, setFileError] = useState(false);
  const [publishSelected, setPublishSelected] = useState(false);
  // Saved-but-incomplete uploads the form can no longer retry because another
  // file was chosen. Kept by media id only; a filename is never treated as identity.
  const [unresolved, setUnresolved] = useState<UnresolvedUpload[]>([]);
  // Explicit, observational status reads only; never changes saved/unresolved state.
  const [statusChecker] = useState(createDefaultUploadStatusChecker);

  // Capture date follows the selected beach's local today until the person
  // edits it; an explicit date (e.g. from a Surf Drop) is kept. No beach
  // selected means no zone, so the date stays blank rather than guessed.
  const zoneOf = (beachId: string | undefined) =>
    beaches.find((beach) => beach.id === beachId)?.timezone ?? null;
  const [captureDate, setCaptureDate] = useState<CaptureDateDefault>(() =>
    initialCaptureDate(defaultCaptureDate, zoneOf(defaultBeachId)),
  );
  const selectBeach = (beachId: string) =>
    setCaptureDate((current) => captureDateForBeach(current, zoneOf(beachId)));
  const editCaptureDate = (value: string) => setCaptureDate(captureDateEdited(value));

  async function runUpload(form: HTMLFormElement, file: File) {
    if (unknownTransferRef.current) return;
    if (refusedRef.current) return;
    if (refusedFilesRef.current.has(refusedFileKey(file))) return;
    // Independent of the ref: a captured unknown stage never authorizes a send.
    if (saved?.stage === "upload") return;
    const acquired = lock.acquire();
    if (acquired === "busy") return;
    if (acquired === "offline") {
      setPhase("error");
      setMessage(OFFLINE_SUBMIT_MESSAGE);
      setRetryFile(file);
      return;
    }
    busyRef.current = true;
    // An observation made before this retry no longer describes the saved file.
    if (savedMediaId) statusChecker.invalidate(savedMediaId);
    try {
      const formData = new FormData(form);
      const beachId = String(formData.get("beach_id") ?? "");
      const captureLocalDate = String(formData.get("capture_local_date") ?? "");
      const captureTakenLocal = String(formData.get("capture_taken_local") ?? "").trim();
      const submitForPublic = formData.get("submit_for_public") === "on";

      setPhase("validating");
      setMessage(null);
      setFileError(false);
      setStage(null);
      const captureProblem = checkCaptureFactsShape({ captureLocalDate, captureTakenLocal });
      if (captureProblem) {
        setPhase("error");
        setMessage(captureProblem);
        return;
      }
      const validated = validateMediaFile({
        mimeType: file.type,
        sizeBytes: file.size,
        fileName: file.name,
      });
      if (!validated.ok) {
        setPhase("error");
        setMessage(validated.message);
        setFileError(true);
        return;
      }

      setPhase("uploading");
      const result = await uploadPrivateMediaFile({
        file,
        beachId,
        surfDropId: surfDropId ?? null,
        captureTakenLocal,
        captureLocalDate,
        submitForPublic,
        savedMediaId,
        resumeFrom: savedMediaId && savedStage === "finalize" ? "finalize" : undefined,
        onStage: setStage,
      });
      setStage(null);

      if (!result.ok && result.refusal === "video_duration") {
        // Definite: end retries for this file and its saved id, drop stale
        // uncertainty, and ask for a replacement instead of re-uploading it.
        refusedRef.current = true;
        refusedFilesRef.current.add(refusedFileKey(file));
        setRefused(true);
        setPhase("error");
        setMessage(durationRefusalMessage(result));
        setFileError(true);
        setSaved(undefined);
        if (result.mediaId) setLastMediaId(result.mediaId);
        setRetryFile(null);
        return;
      }

      if (!result.ok) {
        const next = nextSavedUploadState(saved, result);
        if (next?.stage === "upload") unknownTransferRef.current = next.mediaId;
        setPhase("error");
        setMessage(next ? savedUploadMessage(next, result) : result.message);
        setFileError(result.stage === "validation");
        setSaved(next);
        if (result.mediaId) setLastMediaId(result.mediaId);
        setRetryFile(file);
        return;
      }

      setLastMediaId(result.mediaId);
      setSaved(undefined);
      setPhase("done");
      // Leaving would unmount the unresolved-uploads list; stay until the user
      // navigates explicitly (the "Back to drop" link remains available).
      const stayForUnresolved = Boolean(surfDropId) && unresolved.length > 0;
      setMessage(
        (result.alreadyPublic
          ? "Already public: this saved file was published earlier, so nothing changed. Reports and takedowns still apply."
          : result.publication === "published"
          ? "Uploaded and published publicly. Reports and takedowns still apply."
          : "Uploaded to private storage. Not visible in public galleries.") +
          (stayForUnresolved
            ? " Not returning to the drop automatically because earlier uploads below still need checking; use “Back to drop” when ready."
            : ""),
      );
      setRetryFile(null);
      startTransition(() => {
        router.refresh();
        if (surfDropId && !stayForUnresolved) {
          router.push(`/studio/drops/${surfDropId}`);
        }
      });
    } catch {
      setStage(null);
      setPhase("error");
      setMessage(UNCONFIRMED_SUBMIT_MESSAGE);
      setRetryFile(file);
    } finally {
      busyRef.current = false;
      lock.release();
    }
  }

  const busy = pending || phase === "uploading" || phase === "validating";
  const unknownTransfer = savedStage === "upload";

  return (
    <form
      className="space-y-5"
      aria-busy={phase === "uploading" || phase === "validating"}
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const fileInput = form.elements.namedItem("file") as HTMLInputElement;
        if (unknownTransferRef.current) return;
        if (refusedRef.current) return;
        if (selectionGeneration !== selectionGenerationRef.current) return;
        const file = fileInput.files?.[0] ?? retryFile;
        if (!file) {
          setPhase("error");
          setMessage("Choose a photo or video file.");
          setFileError(true);
          return;
        }
        void runUpload(form, file);
      }}
    >
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-zinc-800">Beach</span>
        <select
          name="beach_id"
          required
          defaultValue={defaultBeachId ?? ""}
          onChange={(event) => selectBeach(event.target.value)}
          className="rounded-md border border-zinc-300 bg-white px-3 py-2"
        >
          <option value="" disabled>
            Select beach
          </option>
          {beaches.map((beach) => (
            <option key={beach.id} value={beach.id}>
              {beach.name}
            </option>
          ))}
        </select>
      </label>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-800">Capture date (beach local)</span>
          <input
            type="date"
            name="capture_local_date"
            required
            value={captureDate.value}
            onChange={(event) => editCaptureDate(event.target.value)}
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-800">
            Capture time (beach local, optional)
          </span>
          <input
            type="time"
            name="capture_taken_local"
            defaultValue={defaultCaptureTime ?? ""}
            aria-describedby="capture-time-help"
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
      </div>
      <p id="capture-time-help" className="text-xs text-zinc-500">
        Beach and capture date are required. Leave the time blank if you do not
        know it — it stays unknown and is never filled in for you. Capture time is what you enter here — EXIF is never treated as identity or
        attendance proof. Upload time is recorded separately.
      </p>

      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor={FILE_INPUT_ID} className="font-medium text-zinc-800">Photo or video</label>
        <input
          id={FILE_INPUT_ID}
          type="file"
          name="file"
          accept={MEDIA_ALLOWED_MIME.join(",")}
          aria-describedby={fileError ? `${FILE_HELP_ID} ${ERROR_ID}` : FILE_HELP_ID}
          aria-invalid={fileError || undefined}
          disabled={busy}
          onChange={(event) => {
            if (busyRef.current) {
              // Defence in depth beside `disabled`: refuse the selection rather
              // than let the in-flight file's saved id attach to it.
              event.target.value = "";
              return;
            }
            // A newly chosen file must never be swapped for an earlier saved asset,
            // and the earlier asset's unresolved state must not be discarded.
            if (saved) {
              const record: UnresolvedUpload = { ...saved, fileName: retryFile?.name ?? "Earlier file" };
              setUnresolved((prev) => [...prev.filter((entry) => entry.mediaId !== record.mediaId), record]);
            }
            unknownTransferRef.current = null;
            const chosen = event.target.files?.[0];
            const sameRefused = chosen ? refusedFilesRef.current.has(refusedFileKey(chosen)) : false;
            refusedRef.current = sameRefused;
            setRefused(sameRefused);
            selectionGenerationRef.current += 1;
            setSelectionGeneration(selectionGenerationRef.current);
            setSaved(undefined);
            setRetryFile(null);
            if (sameRefused) {
              setFileError(true);
              setPhase("error");
              setMessage(SAME_REFUSED_FILE_MESSAGE);
              return;
            }
            setFileError(false);
            if (phase === "error") {
              setPhase("idle");
              setMessage(null);
            }
          }}
          className="rounded-md border border-zinc-300 bg-white px-3 py-2 file:mr-3 file:rounded file:border-0 file:bg-zinc-900 file:px-3 file:py-1.5 file:text-sm file:text-zinc-50 aria-[invalid=true]:border-red-700"
        />
        <span id={FILE_HELP_ID} className="text-xs text-zinc-500">
          JPEG, PNG, WebP, MP4, or MOV up to{" "}
          {Math.floor(MEDIA_MAX_BYTES / (1024 * 1024))} MB. Stored in private
          Storage first. Videos must be 20 seconds or less. Trim longer clips before
          uploading; BeachHero does not trim videos automatically. Your browser
          checks first, and BeachHero measures the stored video again before it
          is ready or published.
        </span>
      </div>

      <label className="flex items-start gap-2 text-sm text-zinc-700">
        <input type="checkbox" name="submit_for_public" checked={publishSelected} onChange={(event)=>setPublishSelected(event.target.checked)} className="mt-1" />
        <span>
          {savedStage === "publication" ? (
            <>
              Publish the saved file publicly. Anyone can view it without a request.
              While unchecked, a retry sends no publication request; unchecking does
              not withdraw media that may already be public (if you can find it in your
              Media library, its controls can unpublish it). Reports and takedowns still apply.
            </>
          ) : (
            <>
              Publish publicly after upload. Anyone can view it without a request.
              Unchecked keeps the file private. Reports and takedowns still apply.
            </>
          )}
        </span>
      </label>

      <div className="flex flex-wrap gap-3">
        <button
          type="submit"
          className={primaryButtonClass}
          disabled={busy || unknownTransfer || refused}
        >
          {phase === "uploading"
            ? stage === "publishing" ? "Requesting publication…"
              : savedMediaId ? (savedStage === "finalize" ? "Retrying finalization…" : "Retrying publication…")
              : "Checking file and uploading…"
            : unknownTransfer
              ? "Upload outcome unknown (choose a new file to upload)"
            : refused
              ? "Choose a clip of 20 seconds or less"
            : savedMediaId
              ? savedStage === "finalize" ? "Retry finalizing saved file"
                : publishSelected ? "Retry publication for saved media"
                : "Retry publication (check “Publish publicly” first)"
            : phase === "error" && retryFile
              ? "Check file and retry"
              : publishSelected ? "Upload and publish publicly" : "Upload privately"}
        </button>
        {surfDropId ? (
          <a href={`/studio/drops/${surfDropId}`} className={secondaryButtonClass}>
            Back to drop
          </a>
        ) : null}
      </div>

      <p role="status" className="text-sm text-zinc-600" aria-live="polite">
        {phase === "validating" && "Validating file…"}
        {phase === "uploading" && stageText(stage, savedMediaId ? savedStage ?? "publication" : undefined)}
        {phase === "done" && (message ?? "Done.")}
        {phase === "idle" && !message
          ? "Uploads stay private unless you opt in to public publication. No moderator preapproval; reports and takedowns still apply."
          : null}
        {phase === "idle" && message ? message : null}
      </p>
      <p id={ERROR_ID} role="alert" className="text-sm text-red-800">
        {phase === "error" ? (message ?? "Upload failed.") : null}
      </p>
      {phase === "error" && saved ? (
        <UploadStatusCheck
          checker={statusChecker}
          mediaId={saved.mediaId}
          fileName={retryFile?.name ?? "Saved file"}
          disabled={busy}
        />
      ) : null}
      {lastMediaId ? (
        <p className="text-xs text-zinc-500">Media id: {lastMediaId}</p>
      ) : null}
      {unresolved.length > 0 ? (
        <section aria-labelledby={UNRESOLVED_HEADING_ID} className="space-y-2 border border-amber-300 bg-amber-50 px-4 py-3">
          <h3 id={UNRESOLVED_HEADING_ID} className="text-sm font-medium text-zinc-900">
            Earlier uploads that still need checking
          </h3>
          <ul className="space-y-2">
            {unresolved.map((entry) => (
              <li key={entry.mediaId} data-unresolved-media={entry.mediaId} className="text-xs text-zinc-700">
                <span className="font-medium text-zinc-900">{entry.fileName}</span> · media id {entry.mediaId}.{" "}
                {unresolvedStatusText(entry)} This form can no longer retry it, and BeachHero
                cannot confirm its outcome for you yet. Your{" "}
                <a href="/studio/media" className="underline">Media library</a> lists your 100
                most recent uploads by type, beach, capture date and upload time; it does not
                show media ids, so it may not identify this file
                {entry.stage === "publication" ? ". If you do find it there, its controls show and change publication" : ""}.
                Uploading the same file again creates a separate copy and does not resolve this one.
                <UploadStatusCheck checker={statusChecker} mediaId={entry.mediaId} fileName={entry.fileName} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </form>
  );
}
