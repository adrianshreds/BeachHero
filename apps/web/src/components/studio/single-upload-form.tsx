"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { uploadPrivateMediaFile } from "@/lib/media/upload-client";
import { todayInTimeZone } from "@/lib/auth/beach-time";
import {
  MEDIA_ALLOWED_MIME,
  MEDIA_MAX_BYTES,
  validateMediaFile,
} from "@/lib/media/upload-rules";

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

export function SingleUploadForm({
  beaches,
  surfDropId,
  defaultBeachId,
  defaultCaptureDate,
  defaultCaptureTime,
}: SingleUploadFormProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [lastMediaId, setLastMediaId] = useState<string | null>(null);
  const [retryFile, setRetryFile] = useState<File | null>(null);

  const defaultTimezone =
    beaches.find((b) => b.id === defaultBeachId)?.timezone ??
    beaches[0]?.timezone;
  const today = defaultTimezone ? todayInTimeZone(defaultTimezone) : "";

  async function runUpload(form: HTMLFormElement, file: File) {
    const formData = new FormData(form);
    const beachId = String(formData.get("beach_id") ?? "");
    const captureLocalDate = String(formData.get("capture_local_date") ?? "");
    const captureTakenLocal = String(formData.get("capture_taken_local") ?? "");
    const submitForPublic = formData.get("submit_for_public") === "on";

    setPhase("validating");
    setMessage(null);
    const validated = validateMediaFile({
      mimeType: file.type,
      sizeBytes: file.size,
      fileName: file.name,
    });
    if (!validated.ok) {
      setPhase("error");
      setMessage(validated.message);
      return;
    }

    setPhase("uploading");
    try {
      const result = await uploadPrivateMediaFile({
        file,
        beachId,
        surfDropId: surfDropId ?? null,
        captureTakenLocal,
        captureLocalDate,
        submitForPublic,
      });

      if (!result.ok) {
        setPhase("error");
        setMessage(result.message);
        setRetryFile(file);
        return;
      }

      setLastMediaId(result.mediaId);
      setPhase("done");
      setMessage(
        submitForPublic
          ? "Uploaded privately and submitted for moderation review."
          : "Uploaded to private storage. Not visible in public galleries.",
      );
      setRetryFile(null);
      startTransition(() => {
        router.refresh();
        if (surfDropId) {
          router.push(`/studio/drops/${surfDropId}`);
        }
      });
    } catch (error) {
      setPhase("error");
      setMessage(
        error instanceof Error ? error.message : "Unexpected upload failure.",
      );
      setRetryFile(file);
    }
  }

  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const fileInput = form.elements.namedItem("file") as HTMLInputElement;
        const file = fileInput.files?.[0] ?? retryFile;
        if (!file) {
          setPhase("error");
          setMessage("Choose a photo or video file.");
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
          <span className="font-medium text-zinc-800">Capture date (local time at the beach)</span>
          <input
            type="date"
            name="capture_local_date"
            required
            defaultValue={defaultCaptureDate ?? today}
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-800">Capture time (local time at the beach)</span>
          <input
            type="time"
            name="capture_taken_local"
            required
            defaultValue={defaultCaptureTime ?? "09:00"}
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
      </div>
      <p className="text-xs text-zinc-500">
        Capture time is what you enter here — EXIF is never treated as identity or
        attendance proof. Upload time is recorded separately.
      </p>

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-zinc-800">Photo or video</span>
        <input
          type="file"
          name="file"
          accept={MEDIA_ALLOWED_MIME.join(",")}
          className="rounded-md border border-zinc-300 bg-white px-3 py-2 file:mr-3 file:rounded file:border-0 file:bg-zinc-900 file:px-3 file:py-1.5 file:text-sm file:text-zinc-50"
        />
        <span className="text-xs text-zinc-500">
          JPEG, PNG, WebP, MP4, or MOV up to{" "}
          {Math.floor(MEDIA_MAX_BYTES / (1024 * 1024))} MB. Stored in private
          Storage first.
        </span>
      </label>

      <label className="flex items-start gap-2 text-sm text-zinc-700">
        <input type="checkbox" name="submit_for_public" className="mt-1" />
        <span>
          Submit for public gallery after upload. A moderator must approve before
          anything appears publicly. Unchecked keeps the file private.
        </span>
      </label>

      <div className="flex flex-wrap gap-3">
        <button
          type="submit"
          className={primaryButtonClass}
          disabled={pending || phase === "uploading" || phase === "validating"}
        >
          {phase === "uploading"
            ? "Uploading…"
            : phase === "error" && retryFile
              ? "Retry upload"
              : "Upload privately"}
        </button>
        {surfDropId ? (
          <a href={`/studio/drops/${surfDropId}`} className={secondaryButtonClass}>
            Back to drop
          </a>
        ) : null}
      </div>

      <p role="status" className="text-sm text-zinc-600" aria-live="polite">
        {phase === "validating" && "Validating file…"}
        {phase === "uploading" && "Uploading to private Storage…"}
        {phase === "done" && (message ?? "Done.")}
        {phase === "error" && (message ?? "Upload failed.")}
        {phase === "idle" && !message
          ? "Files stay in media-private until moderation publishes."
          : null}
        {phase === "idle" && message ? message : null}
      </p>
      {lastMediaId ? (
        <p className="text-xs text-zinc-500">Media id: {lastMediaId}</p>
      ) : null}
    </form>
  );
}
