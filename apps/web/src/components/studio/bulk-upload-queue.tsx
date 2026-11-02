"use client";

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { runBulkUploadJobs } from "@/lib/media/bulk-queue";
import { uploadPrivateMediaFile } from "@/lib/media/upload-client";
import {
  MEDIA_ALLOWED_MIME,
  MEDIA_MAX_BYTES,
  validateMediaFile,
} from "@/lib/media/upload-rules";
import type { BeachOption } from "./single-upload-form";

type QueueItem = {
  id: string;
  file: File;
  status: "queued" | "uploading" | "done" | "error";
  message?: string;
  mediaId?: string;
};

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

export function BulkUploadQueue({ beaches, drops }: BulkUploadQueueProps) {
  const router = useRouter();
  const [items, setItems] = useState<QueueItem[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [beachId, setBeachId] = useState(beaches[0]?.id ?? "");
  const [surfDropId, setSurfDropId] = useState("");
  const [captureLocalDate, setCaptureLocalDate] = useState(
    drops[0]?.capture_local_date ??
      new Intl.DateTimeFormat("en-CA", {
        timeZone: beaches[0]?.timezone ?? "America/Los_Angeles",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date()),
  );
  const [captureTakenLocal, setCaptureTakenLocal] = useState("09:00");
  const [submitForPublic, setSubmitForPublic] = useState(false);
  const [running, setRunning] = useState(false);

  const filteredDrops = useMemo(
    () => drops.filter((drop) => !beachId || drop.beach_id === beachId),
    [drops, beachId],
  );

  const addFiles = useCallback((fileList: FileList | File[]) => {
    const next: QueueItem[] = [];
    for (const file of Array.from(fileList)) {
      const validated = validateMediaFile({
        mimeType: file.type,
        sizeBytes: file.size,
        fileName: file.name,
      });
      next.push({
        id: crypto.randomUUID(),
        file,
        status: validated.ok ? "queued" : "error",
        message: validated.ok ? undefined : validated.message,
      });
    }
    setItems((prev) => [...prev, ...next]);
  }, []);

  async function processQueue(targetIds?: string[]) {
    if (running || !beachId) return;

    const selected = items.filter((item) =>
      targetIds
        ? targetIds.includes(item.id) &&
          (item.status === "queued" || item.status === "error")
        : item.status === "queued" || item.status === "error",
    );
    if (selected.length === 0) return;

    setRunning(true);
    const jobs = selected.map((item) => ({ id: item.id, file: item.file }));
    setItems((prev) =>
      prev.map((item) =>
        jobs.some((job) => job.id === item.id)
          ? { ...item, status: "queued", message: undefined }
          : item,
      ),
    );

    await runBulkUploadJobs({
      jobs,
      concurrency: CONCURRENCY,
      upload: (job) =>
        uploadPrivateMediaFile({
          file: job.file,
          beachId,
          surfDropId: surfDropId || null,
          captureTakenLocal,
          captureLocalDate,
          submitForPublic,
        }),
      onItemStart: (job) => {
        setItems((prev) =>
          prev.map((item) =>
            item.id === job.id
              ? { ...item, status: "uploading", message: "Uploading…" }
              : item,
          ),
        );
      },
      onItemResult: (job, result) => {
        setItems((prev) =>
          prev.map((item) =>
            item.id === job.id
              ? result.ok
                ? {
                    ...item,
                    status: "done",
                    mediaId: result.mediaId,
                    message: "Private upload ready",
                  }
                : {
                    ...item,
                    status: "error",
                    message: result.message,
                  }
              : item,
          ),
        );
      },
      onSettled: () => {
        setRunning(false);
        router.refresh();
      },
    });
  }

  const counts = {
    queued: items.filter((i) => i.status === "queued").length,
    uploading: items.filter((i) => i.status === "uploading").length,
    done: items.filter((i) => i.status === "done").length,
    error: items.filter((i) => i.status === "error").length,
  };

  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-800">Beach</span>
          <select
            value={beachId}
            onChange={(event) => {
              setBeachId(event.target.value);
              setSurfDropId("");
            }}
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
            onChange={(event) => {
              const id = event.target.value;
              setSurfDropId(id);
              const drop = drops.find((d) => d.id === id);
              if (drop) {
                setBeachId(drop.beach_id);
                setCaptureLocalDate(drop.capture_local_date);
              }
            }}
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
            value={captureLocalDate}
            onChange={(event) => setCaptureLocalDate(event.target.value)}
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-800">Capture time (beach local)</span>
          <input
            type="time"
            value={captureTakenLocal}
            onChange={(event) => setCaptureTakenLocal(event.target.value)}
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
      </div>

      <label className="flex items-start gap-2 text-sm text-zinc-700">
        <input
          type="checkbox"
          checked={submitForPublic}
          onChange={(event) => setSubmitForPublic(event.target.checked)}
          className="mt-1"
        />
        <span>
          Submit each successful file for public gallery review (still private
          until a moderator approves).
        </span>
      </label>

      <div
        role="button"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            document.getElementById("bulk-file-input")?.click();
          }
        }}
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
          if (event.dataTransfer.files?.length) {
            addFiles(event.dataTransfer.files);
          }
        }}
        className={[
          "flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 border-2 border-dashed px-4 py-8 text-center",
          dragOver ? "border-zinc-900 bg-zinc-100" : "border-zinc-300 bg-white",
        ].join(" ")}
        onClick={() => document.getElementById("bulk-file-input")?.click()}
      >
        <p className="text-sm font-medium text-zinc-900">
          Drag and drop photos/videos here
        </p>
        <p className="max-w-md text-xs text-zinc-500">
          Or click to choose files. JPEG/PNG/WebP/MP4/MOV up to{" "}
          {Math.floor(MEDIA_MAX_BYTES / (1024 * 1024))} MB each. One failed file
          does not cancel the rest.
        </p>
        <input
          id="bulk-file-input"
          type="file"
          multiple
          accept={MEDIA_ALLOWED_MIME.join(",")}
          className="sr-only"
          onChange={(event) => {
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
          {running ? "Uploading…" : "Start queue"}
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          disabled={running || counts.error === 0}
          onClick={() =>
            void processQueue(
              items.filter((item) => item.status === "error").map((item) => item.id),
            )
          }
        >
          Retry failed
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          disabled={running || items.length === 0}
          onClick={() => setItems([])}
        >
          Clear list
        </button>
        <p className="text-sm text-zinc-500">
          {counts.done} done · {counts.error} failed · {counts.queued} queued ·{" "}
          {counts.uploading} uploading
        </p>
      </div>

      {items.length > 0 ? (
        <ul className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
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
                  {(item.file.size / (1024 * 1024)).toFixed(2)} MB · {item.status}
                  {item.mediaId ? ` · ${item.mediaId}` : ""}
                </p>
                {item.message ? (
                  <p className="text-xs text-zinc-600">{item.message}</p>
                ) : null}
              </div>
              {item.status === "error" ? (
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={running}
                  onClick={() => void processQueue([item.id])}
                >
                  Retry
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
