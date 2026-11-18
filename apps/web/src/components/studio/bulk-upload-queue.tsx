"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { getCurrentConnectivityHint } from "@/components/offline-notice";
import { OFFLINE_SUBMIT_MESSAGE, UNCONFIRMED_SUBMIT_MESSAGE, useSubmissionLock } from "@/components/use-reliable-submit";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { runBulkUploadJobs } from "@/lib/media/bulk-queue";
import {
  beachLocalToday,
  buildBulkCaptureFacts,
} from "@/lib/media/capture-time";
import { uploadPrivateMediaFile, type UploadClientResult, type UploadStage } from "@/lib/media/upload-client";
import {
  MEDIA_ALLOWED_MIME,
  MEDIA_MAX_BYTES,
  validateMediaFile,
} from "@/lib/media/upload-rules";
import {
  SAME_REFUSED_FILE_MESSAGE,
  durationRefusalMessage,
  refusedFileKey,
  nextSavedUploadState,
  savedUploadMessage,
  type BeachOption,
  type SavedUploadState,
} from "./single-upload-form";
import { createDefaultUploadStatusChecker, UploadStatusCheck } from "./upload-status-check";

type QueueItem = {
  id: string;
  file: File;
  /** `invalid`: rejected by local browser checks; never sent and not retryable. */
  /**
   * `refused`: the server measured the stored video and definitely refused it
   * (HERO-43, over 20 seconds or unmeasurable). Terminal: never retried or
   * re-uploaded; a replacement file is needed. With `mediaId` it is a saved
   * private file the server confirmed is not public.
   */
  status: "queued" | "uploading" | "done" | "error" | "invalid" | "refused";
  message?: string;
  mediaId?: string;
  savedMediaId?: string;
  /** `upload`: transfer outcome unknown; observation only, never retried or removed. */
  savedStage?: SavedUploadState["stage"];
  /** Lost acknowledgement for the saved stage; sticky until a confirmed success. */
  uncertain?: boolean;
  stage?: UploadStage;
  publication?: "published" | "private";
  /** Done: the server found it already public; this run changed nothing. */
  alreadyPublic?: boolean;
  /** Error: the server's duration check stopped before this stage; nothing changed. */
  verificationStopped?: boolean;
};

const FILE_HELP_ID = "bulk-file-help";

/** Stage-based copy only; no byte percentage is available or claimed. */
function itemStatusText(item: QueueItem): string {
  switch (item.status) {
    case "queued":
      return "queued";
    case "invalid":
      return "not accepted";
    case "refused":
      return item.mediaId
        ? "saved privately · not published (over 20 seconds or unverifiable) · replace with a shorter clip"
        : "not accepted (over 20 seconds or unverifiable) · replace with a shorter clip";
    case "done":
      if (item.alreadyPublic) return "already public · published earlier";
      return item.publication === "published" ? "published publicly" : "saved privately";
    case "uploading":
      if (item.stage === "publishing") return "saved · publication pending";
      if (item.stage === "finalizing") return "stored privately · finalizing";
      if (item.stage === "uploading") return "uploading to private Storage";
      return item.savedMediaId ? "retrying saved file" : "checking file";
    case "error":
      if (item.savedStage === "upload") return "upload outcome unknown · not retried";
      if (item.savedStage === "publication") {
        if (item.uncertain) return "saved · publication status unknown (may already be public)";
        return item.verificationStopped
          ? "saved privately · not published (length check stopped) · retry without re-upload"
          : "saved · publication not confirmed";
      }
      if (item.savedStage === "finalize") {
        if (item.uncertain) return "stored privately · finalization unknown (cannot be confirmed here; no reconciliation yet)";
        return item.verificationStopped
          ? "saved privately · not ready (length check stopped) · retry without re-upload"
          : "stored privately · not finalized";
      }
      return "failed";
  }
}

function savedStateOf(item: QueueItem): SavedUploadState | undefined {
  return item.savedMediaId && item.savedStage
    ? { mediaId: item.savedMediaId, stage: item.savedStage, uncertain: Boolean(item.uncertain) }
    : undefined;
}

function failedItem(item: QueueItem, result: Extract<UploadClientResult, { ok: false }>): QueueItem {
  if (result.refusal === "video_duration") {
    // Definite: drop the saved id and any stale uncertainty so nothing retries it.
    return {
      ...item,
      status: "refused",
      stage: undefined,
      savedMediaId: undefined,
      savedStage: undefined,
      uncertain: undefined,
      mediaId: result.mediaId ?? item.savedMediaId ?? item.mediaId,
      message: durationRefusalMessage(result),
    };
  }
  if (result.stage === "validation") {
    return { ...item, status: "invalid", stage: undefined, message: result.message };
  }
  const next = nextSavedUploadState(savedStateOf(item), result);
  return {
    ...item,
    status: "error",
    stage: undefined,
    savedMediaId: next?.mediaId,
    savedStage: next?.stage,
    uncertain: next?.uncertain,
    verificationStopped: next !== undefined && result.stopped === "duration_verification" ? true : undefined,
    mediaId: next?.mediaId ?? item.mediaId,
    message: next ? savedUploadMessage(next, result) : result.message,
  };
}

type BulkUploadQueueProps = {
  beaches: BeachOption[];
  drops: Array<{
    id: string;
    title: string;
    beach_id: string;
    capture_local_date: string;
  }>;
};

const CONCURRENCY = 2;

/** Run settings chosen in the form; read live at dispatch, frozen for that run. */
type FormSelection = {
  beachId: string;
  surfDropId: string;
  captureLocalDate: string;
  captureTakenLocal: string;
  submitForPublic: boolean;
  /**
   * True once the capture date was typed or taken from a chosen Surf Drop.
   * Until then the date follows the selected beach's local today.
   */
  captureDateExplicit: boolean;
};

/** Unknown-transfer items keep their reserved id but are never sent again. */
function isUnknownTransfer(item: QueueItem): boolean {
  return item.status === "error" && item.savedStage === "upload";
}

export function BulkUploadQueue({ beaches, drops }: BulkUploadQueueProps) {
  const router = useRouter();
  const lock = useSubmissionLock();
  const [message, setMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [items, setItemsState] = useState<QueueItem[]>([]);
  // Synchronous current queue: run selection reads this, never a handler's
  // captured `items`, so a stale handler cannot replay a done/saved item fresh.
  const itemsRef = useRef<QueueItem[]>([]);
  // Sole queue writer: updates the current-state ref, then renders it.
  const setItems = useCallback((update: (prev: QueueItem[]) => QueueItem[]) => {
    itemsRef.current = update(itemsRef.current);
    setItemsState(itemsRef.current);
  }, []);
  const [dragOver, setDragOver] = useState(false);
  const [beachId, setBeachId] = useState(beaches[0]?.id ?? "");
  const [surfDropId, setSurfDropId] = useState("");
  const [captureLocalDate, setCaptureLocalDate] = useState(
    drops[0]?.capture_local_date ?? beachLocalToday(beaches[0]?.timezone),
  );
  // Blank = exact time unknown; never prefilled with a fabricated time.
  const [captureTakenLocal, setCaptureTakenLocal] = useState("");
  const [submitForPublic, setSubmitForPublicState] = useState(false);
  const [running, setRunning] = useState(false);
  // Synchronous guard so files cannot be added through stale handlers mid-run.
  const runningRef = useRef(false);
  // Synchronous latest form selection, so a handler from an older render cannot
  // dispatch with settings the user has since changed (e.g. unchecked Publish).
  const formRef = useRef<FormSelection>({ beachId, surfDropId, captureLocalDate, captureTakenLocal, submitForPublic, captureDateExplicit: false });
  // Sole form writer: updates the live selection, then renders it. Settings are
  // fixed while a batch runs, so captured handlers/setters are no-ops then.
  const setForm = useCallback((patch: Partial<FormSelection>) => {
    if (runningRef.current) return;
    const next = { ...formRef.current, ...patch };
    formRef.current = next;
    setBeachId(next.beachId);
    setSurfDropId(next.surfDropId);
    setCaptureLocalDate(next.captureLocalDate);
    setCaptureTakenLocal(next.captureTakenLocal);
    setSubmitForPublicState(next.submitForPublic);
  }, []);
  // Publish intent changes only through the live selection.
  const setSubmitForPublic = (checked: boolean) => setForm({ submitForPublic: checked });
  // An unedited capture date follows the newly selected beach's local today;
  // a typed or Surf Drop date is kept. The zone comes from the latest committed
  // options (older handlers may hold a stale list); when the beach's zone is
  // not known there, the current date is kept rather than blanked.
  const selectBeach = (id: string) => {
    const known = optionsRef.current?.beaches ?? beaches;
    const today = beachLocalToday(known.find((beach) => beach.id === id)?.timezone);
    setForm(
      formRef.current.captureDateExplicit || !today
        ? { beachId: id, surfDropId: "" }
        : { beachId: id, surfDropId: "", captureLocalDate: today },
    );
  };
  const editCaptureDate = (value: string) =>
    setForm({ captureLocalDate: value, captureDateExplicit: true });
  // A chosen Surf Drop sets its beach and its explicit capture date.
  const selectDrop = (id: string) => {
    const drop = drops.find((d) => d.id === id);
    setForm(drop
      ? { surfDropId: id, beachId: drop.beach_id, captureLocalDate: drop.capture_local_date, captureDateExplicit: true }
      : { surfDropId: id });
  };
  // Synchronous record of unknown-transfer item ids, so stale handlers holding an
  // older `items` snapshot still cannot replay them.
  const unknownTransferRef = useRef<Set<string>>(new Set());
  // Every file the server refused in this page session, by refusedFileKey. A
  // re-added copy is listed as refused at once and never dispatched.
  const refusedFilesRef = useRef<Set<string>>(new Set());
  // Explicit, observational status reads only; never changes queue items.
  const [statusChecker] = useState(createDefaultUploadStatusChecker);
  // Beach/Drop options from the latest COMMITTED render, for dispatch checks by
  // handlers from older renders. Written only by the root element's callback ref
  // (commit phase), never during a render that might be discarded. `null` means
  // the root is detached: no new dispatch until a committed reattach. The server
  // still validates beach/Drop authoritatively.
  const optionsRef = useRef<{ beaches: BeachOption[]; drops: BulkUploadQueueProps["drops"] } | null>({ beaches, drops });
  const commitOptions = useMemo(() => {
    const entry = { beaches, drops };
    return (node: HTMLDivElement | null) => {
      if (node) optionsRef.current = entry;
      // Only this callback's own attach is withdrawn, so a superseded callback's
      // late detach cannot invalidate a newer committed root.
      else if (optionsRef.current === entry) optionsRef.current = null;
    };
  }, [beaches, drops]);

  const filteredDrops = useMemo(
    () => drops.filter((drop) => !beachId || drop.beach_id === beachId),
    [drops, beachId],
  );

  const addFiles = useCallback((fileList: FileList | File[]) => {
    const next: QueueItem[] = [];
    let rejected = 0;
    for (const file of Array.from(fileList)) {
      const validated = validateMediaFile({
        mimeType: file.type,
        sizeBytes: file.size,
        fileName: file.name,
      });
      if (!validated.ok) rejected += 1;
      if (validated.ok && refusedFilesRef.current.has(refusedFileKey(file))) {
        rejected += 1;
        next.push({ id: crypto.randomUUID(), file, status: "refused", message: SAME_REFUSED_FILE_MESSAGE });
        continue;
      }
      next.push({
        id: crypto.randomUUID(),
        file,
        status: validated.ok ? "queued" : "invalid",
        message: validated.ok ? undefined : validated.message,
      });
    }
    setItems((prev) => [...prev, ...next]);
    setNotice(
      `${next.length} file${next.length === 1 ? "" : "s"} added` +
        (rejected ? `; ${rejected} not accepted (see list)` : "") +
        ". Start the queue when ready.",
    );
  }, [setItems]);

  async function processQueue(targetIds?: string[]) {
    // One live snapshot at dispatch; the whole run uses it, so mid-run edits
    // apply to the next explicit run instead of changing this one halfway.
    const form = formRef.current;
    if (!form.beachId) return;
    const options = optionsRef.current;
    // Detached root (unmounted): refuse new dispatch. A running batch is unaffected.
    if (!options) return;
    const dropCoherent = !form.surfDropId ||
      options.drops.some((drop) => drop.id === form.surfDropId && drop.beach_id === form.beachId);
    if (!options.beaches.some((beach) => beach.id === form.beachId) || !dropCoherent) {
      setMessage("Choose the beach and Surf Drop again, then start the queue.");
      return;
    }

    // Current state only: `targetIds` may come from an older render and only
    // narrows the selection; status and saved fields are read fresh here.
    const selected = itemsRef.current.filter((item) =>
      !unknownTransferRef.current.has(item.id) && !isUnknownTransfer(item) &&
      (targetIds
        ? targetIds.includes(item.id) &&
          (item.status === "queued" || item.status === "error")
        : item.status === "queued" || item.status === "error"),
    );
    if (selected.length === 0) return;

    // One capture snapshot for the whole batch so every file gets identical facts.
    const capture = buildBulkCaptureFacts({
      captureLocalDate: form.captureLocalDate,
      captureTakenLocal: form.captureTakenLocal,
    });
    if (!capture.ok) {
      setMessage(capture.message);
      return;
    }

    const acquired = lock.acquire();
    if (acquired === "busy") return;
    if (acquired === "offline") {
      setMessage(OFFLINE_SUBMIT_MESSAGE);
      return;
    }

    runningRef.current = true;
    setRunning(true);
    setMessage(null);
    setNotice(null);
    // `privateOnly`: completed uploads not submitted for publication (a clip
    // saved privately but still awaiting publication is in `retry`, not here).
    // `stopped`: the subset of
    // `retry` already saved privately whose length check stopped before
    // finalize/publish; those keep the saved file and retry without re-upload.
    const tally = { published: 0, alreadyPublic: 0, privateOnly: 0, retry: 0, stopped: 0, invalid: 0, refused: 0, unknown: 0 };
    try {
      const jobs = selected.map((item) => ({ id: item.id, file: item.file, savedMediaId: item.savedMediaId, savedStage: item.savedStage }));
      // Observations made before this retry no longer describe these saved files.
      for (const job of jobs) if (job.savedMediaId) statusChecker.invalidate(job.savedMediaId);
      setItems((prev) =>
        prev.map((item) =>
          jobs.some((job) => job.id === item.id)
            ? { ...item, status: "queued", message: undefined, stage: undefined }
            : item,
        ),
      );

      await runBulkUploadJobs<(typeof jobs)[number]>({
        jobs,
        concurrency: CONCURRENCY,
        upload: async (job) => {
          // A copy of a clip refused earlier in this run or session is never sent.
          if (refusedFilesRef.current.has(refusedFileKey(job.file))) {
            return { ok: false, stage: "validation", refusal: "video_duration", message: SAME_REFUSED_FILE_MESSAGE };
          }
          if (getCurrentConnectivityHint() === "offline") {
            return { ok: false, mediaId: job.savedMediaId, message: "Not started: device appears offline. Earlier work may have completed. Check the results, then retry explicitly." };
          }
          try {
            return await uploadPrivateMediaFile({
            file: job.file,
            beachId: form.beachId,
            surfDropId: form.surfDropId || null,
            captureTakenLocal: capture.facts.captureTakenLocal,
            captureLocalDate: capture.facts.captureLocalDate,
            submitForPublic: form.submitForPublic,
            savedMediaId: job.savedMediaId,
            resumeFrom: job.savedMediaId && job.savedStage === "finalize" ? "finalize" : undefined,
            onStage: (stage) =>
              setItems((prev) =>
                prev.map((item) => (item.id === job.id ? { ...item, stage, message: undefined } : item)),
              ),
            });
          } catch {
            return { ok: false, mediaId: job.savedMediaId, message: UNCONFIRMED_SUBMIT_MESSAGE };
          }
        },
        onItemStart: (job) => {
          setItems((prev) =>
            prev.map((item) =>
              item.id === job.id
                ? { ...item, status: "uploading", stage: undefined, message: job.savedMediaId ? (job.savedStage === "finalize" ? "Retrying finalization for the stored file; no re-upload…" : "Retrying publication for saved media; no re-upload…") : "Checking the file, then uploading if valid…" }
                : item,
            ),
          );
        },
        onItemResult: (job, result) => {
          // Guard from the normalized saved state (explicit `upload` stage or an
          // id with no saved stage), synchronously, before any re-render.
          const normalized = result.ok || result.stage === "validation" || result.refusal ? undefined
            : nextSavedUploadState(
                job.savedMediaId && job.savedStage
                  ? { mediaId: job.savedMediaId, stage: job.savedStage, uncertain: false }
                  : undefined,
                result,
              );
          if (normalized?.stage === "upload") unknownTransferRef.current.add(job.id);
          if (result.ok) {
            if (result.alreadyPublic) tally.alreadyPublic += 1;
            else if (result.publication === "published") tally.published += 1;
            else tally.privateOnly += 1;
          } else if (result.refusal === "video_duration") {
            tally.refused += 1;
            refusedFilesRef.current.add(refusedFileKey(job.file));
          }
          else if (result.stage === "validation") tally.invalid += 1;
          else if (normalized?.stage === "upload") tally.unknown += 1;
          else {
            tally.retry += 1;
            if (normalized && result.stopped === "duration_verification") tally.stopped += 1;
          }
          setItems((prev) =>
            prev.map((item) =>
              item.id === job.id
                ? result.ok
                  ? {
                      ...item,
                      status: "done",
                      stage: undefined,
                      mediaId: result.mediaId,
                      savedMediaId: undefined,
                      savedStage: undefined,
                      uncertain: undefined,
                      publication: result.publication === "published" ? "published" : "private",
                      alreadyPublic: result.alreadyPublic === true,
                      message: result.alreadyPublic
                        ? "Already public: published earlier, so nothing changed"
                        : result.publication === "published" ? "Published publicly" : "Upload ready (not published)",
                    }
                  : failedItem(item, result)
                : item,
            ),
          );
        },
      });
      setNotice(
        `Queue finished: ${tally.published} published, ` +
          (tally.alreadyPublic ? `${tally.alreadyPublic} already public (published earlier, nothing changed), ` : "") +
          `${tally.privateOnly} private-only ${tally.privateOnly === 1 ? "upload" : "uploads"} completed, ` +
          `${tally.retry} need retry` +
          (tally.stopped
            ? ` (${tally.stopped} already saved privately; length check stopped, retry without re-upload)`
            : "") +
          `, ${tally.invalid} not accepted` +
          (tally.refused ? `, ${tally.refused} refused as over 20 seconds or unverifiable (replace with a shorter clip)` : "") +
          (tally.unknown ? `, ${tally.unknown} with unknown upload outcome (not retried)` : "") + ".",
      );
      router.refresh();
    } catch {
      setMessage(UNCONFIRMED_SUBMIT_MESSAGE);
      setItems(prev => prev.map(item => item.status === "uploading"
        ? { ...item, status: "error", message: UNCONFIRMED_SUBMIT_MESSAGE }
        : item));
    } finally {
      runningRef.current = false;
      lock.release();
      setRunning(false);
    }
  }

  const counts = {
    queued: items.filter((i) => i.status === "queued").length,
    uploading: items.filter((i) => i.status === "uploading").length,
    done: items.filter((i) => i.status === "done").length,
    error: items.filter((i) => i.status === "error" && !isUnknownTransfer(i)).length,
    unknown: items.filter(isUnknownTransfer).length,
    invalid: items.filter((i) => i.status === "invalid").length,
    refused: items.filter((i) => i.status === "refused").length,
  };

  return (
    <div ref={commitOptions} className="space-y-6" aria-busy={running}>
      <p role="status" aria-live="polite" className="text-sm text-zinc-600">
        {message ? null : notice ?? (running ? "Processing queue…" : "Queue ready. Start or retry explicitly; reconnecting will not resend files.")}
      </p>
      <p role="alert" className="text-sm text-red-800">
        {message}
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-800">Beach</span>
          <select
            value={beachId}
            disabled={running}
            onChange={(event) => selectBeach(event.target.value)}
            className="rounded-md border border-zinc-300 bg-white px-3 py-2"
          >
            {beaches.map((beach) => (
              <option key={beach.id} value={beach.id}>
                {beach.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-800">Surf Drop (optional)</span>
          <select
            value={surfDropId}
            disabled={running}
            onChange={(event) => selectDrop(event.target.value)}
            className="rounded-md border border-zinc-300 bg-white px-3 py-2"
          >
            <option value="">No drop — standalone private media</option>
            {filteredDrops.map((drop) => (
              <option key={drop.id} value={drop.id}>
                {drop.title} ({drop.capture_local_date})
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-800">Capture date (beach local)</span>
          <input
            type="date"
            required
            value={captureLocalDate}
            disabled={running}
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
            value={captureTakenLocal}
            disabled={running}
            onChange={(event) => setForm({ captureTakenLocal: event.target.value })}
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
      </div>

      <label className="flex items-start gap-2 text-sm text-zinc-700">
        <input
          type="checkbox"
          checked={submitForPublic}
          disabled={running}
          onChange={(event) => setSubmitForPublic(event.target.checked)}
          className="mt-1"
        />
        <span>
          Publish each successful file publicly. Anyone can view it without a
          request.{" "}
          {items.some((item) => item.status === "error" && item.savedStage === "publication")
            ? "While unchecked, retries send no publication request for saved files; unchecking does not withdraw media that may already be public (if you can find it in your Media library, its controls can unpublish it). New uploads stay private."
            : "Unchecked keeps uploads private."}{" "}
          Reports and takedowns still apply.
        </span>
      </label>
      {running ? (
        <p className="text-sm text-zinc-700">
          Settings are fixed for this batch until it finishes. Changes apply to your next start.
        </p>
      ) : null}

      <div
        onDragEnter={(event) => {
          event.preventDefault();
          setDragOver(true);
        }}
        onDragOver={(event) => {
          event.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragOver(false);
          if (runningRef.current) {
            setNotice("Files were not added: wait for the current queue to finish.");
            return;
          }
          if (event.dataTransfer.files?.length) {
            addFiles(event.dataTransfer.files);
          }
        }}
        className={[
          "flex min-h-40 flex-col items-center justify-center gap-2 border-2 border-dashed px-4 py-8 text-center",
          dragOver ? "border-zinc-900 bg-zinc-100" : "border-zinc-300 bg-white",
        ].join(" ")}
      >
        <label htmlFor="bulk-file-input" className="text-sm font-medium text-zinc-900">
          Drag and drop photos/videos here, or choose files
        </label>
        <p id={FILE_HELP_ID} className="max-w-md text-xs text-zinc-500">
          JPEG/PNG/WebP/MP4/MOV up to{" "}
          {Math.floor(MEDIA_MAX_BYTES / (1024 * 1024))} MB each. One failed file
          does not cancel the rest. Videos must be 20 seconds or less. Trim longer
          clips before uploading; BeachHero does not trim videos automatically.
          Your browser checks first, and BeachHero measures each stored video
          again before it is ready or published.
        </p>
        <input
          id="bulk-file-input"
          type="file"
          multiple
          accept={MEDIA_ALLOWED_MIME.join(",")}
          aria-describedby={FILE_HELP_ID}
          disabled={running}
          className="max-w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm file:mr-3 file:rounded file:border-0 file:bg-zinc-900 file:px-3 file:py-1.5 file:text-sm file:text-zinc-50"
          onChange={(event) => {
            if (runningRef.current) {
              event.target.value = "";
              setNotice("Files were not added: wait for the current queue to finish.");
              return;
            }
            if (event.target.files?.length) {
              addFiles(event.target.files);
              event.target.value = "";
            }
          }}
        />
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <button
          type="button"
          className={primaryButtonClass}
          disabled={running || (!counts.queued && !counts.error) || !beachId}
          onClick={() => void processQueue()}
        >
          {running ? "Processing uploads/publication…" : "Start queue"}
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          disabled={running || counts.error === 0}
          onClick={() =>
            void processQueue(
              items.filter((item) => item.status === "error" && !isUnknownTransfer(item)).map((item) => item.id),
            )
          }
        >
          Retry failed
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          disabled={running || items.length === 0}
          onClick={() => {
            if (runningRef.current) return;
            const keep = (entry: QueueItem) => isUnknownTransfer(entry) || unknownTransferRef.current.has(entry.id);
            setItems((prev) => prev.filter(keep));
            setNotice(
              "List cleared. Files already saved stay in your media library." +
                (unknownTransferRef.current.size ? " Uploads with an unknown outcome stay listed so their media ids are not lost." : ""),
            );
          }}
        >
          Clear list
        </button>
        <p className="text-sm text-zinc-500">
          {counts.done} done · {counts.error} need retry · {counts.invalid} not accepted ·{" "}
          {counts.refused ? `${counts.refused} need a shorter clip · ` : ""}
          {counts.unknown ? `${counts.unknown} upload outcome unknown · ` : ""}
          {counts.queued} queued · {counts.uploading} processing
        </p>
      </div>

      {items.length > 0 ? (
        <ul aria-label="Upload queue" className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-zinc-900">
                  {item.file.name}
                </p>
                <p className="text-xs text-zinc-500">
                  {(item.file.size / (1024 * 1024)).toFixed(2)} MB · {itemStatusText(item)}
                  {item.mediaId ? ` · ${item.mediaId}` : ""}
                </p>
                {item.message ? (
                  <p className={item.status === "error" || item.status === "invalid" || item.status === "refused" ? "text-xs text-red-800" : "text-xs text-zinc-600"}>
                    {item.message}
                  </p>
                ) : null}
                {item.status === "error" && item.savedMediaId ? (
                  <UploadStatusCheck
                    checker={statusChecker}
                    mediaId={item.savedMediaId}
                    fileName={item.file.name}
                    disabled={running}
                  />
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2">
                {item.status === "error" && !isUnknownTransfer(item) ? (
                  <button
                    type="button"
                    className={secondaryButtonClass}
                    disabled={running}
                    aria-label={`${item.savedMediaId ? (item.savedStage === "finalize" ? "Retry finalizing" : "Retry publication") : "Check file and retry"}: ${item.file.name}`}
                    onClick={() => void processQueue([item.id])}
                  >
                    {item.savedMediaId ? (item.savedStage === "finalize" ? "Retry finalizing" : "Retry publication") : "Check file and retry"}
                  </button>
                ) : null}
                {item.status !== "uploading" && item.status !== "done" && !isUnknownTransfer(item) ? (
                  <button
                    type="button"
                    className={secondaryButtonClass}
                    disabled={running}
                    aria-label={`Remove ${item.file.name} from list`}
                    onClick={() => {
                      if (runningRef.current || unknownTransferRef.current.has(item.id)) return;
                      setItems((prev) => prev.filter((entry) => entry.id !== item.id || isUnknownTransfer(entry)));
                      setNotice(`${item.file.name} removed from the list.`);
                    }}
                  >
                    Remove
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
