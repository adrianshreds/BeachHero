"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { createDraftAction, publishAction } from "@/app/actions/media";
import type { Beach } from "@/lib/beaches";
import { ACCEPTED_TYPES, MAX_CAPTION, MAX_CLIP_SECONDS, checkUpload, todayLocalIso } from "@/lib/media/rules";

type Phase =
  | { step: "idle" }
  | { step: "working"; label: string }
  | { step: "error"; message: string }
  | { step: "done"; id: string; already: boolean };

function clipSeconds(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    const finish = (duration: number) => {
      clearTimeout(timeout);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
      resolve(duration);
    };
    const timeout = window.setTimeout(() => finish(Number.NaN), 2_000);
    video.onloadedmetadata = () => finish(video.duration);
    video.onerror = () => finish(Number.NaN);
    video.src = url;
  });
}

export function UploadForm({ beaches }: { beaches: Beach[] }) {
  const [phase, setPhase] = useState<Phase>({ step: "idle" });
  // One id per chosen file, so every retry targets the same record.
  const pendingId = useRef<string | null>(null);
  const [today] = useState(() => todayLocalIso());

  async function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    const file = data.get("file");
    if (!(file instanceof File) || file.size === 0) {
      setPhase({ step: "error", message: "Choose a photo or clip." });
      return;
    }
    const check = checkUpload(file);
    if (!check.ok) {
      setPhase({ step: "error", message: check.message });
      return;
    }
    if (check.kind === "clip") {
      setPhase({ step: "working", label: "Checking clip…" });
      const seconds = await clipSeconds(file);
      if (Number.isFinite(seconds) && seconds > MAX_CLIP_SECONDS) {
        setPhase({ step: "error", message: `Clips must be ${MAX_CLIP_SECONDS} seconds or shorter.` });
        return;
      }
    }

    const id = pendingId.current ?? crypto.randomUUID();
    pendingId.current = id;

    setPhase({ step: "working", label: "Saving details…" });
    const draft = await createDraftAction({
      id,
      beachId: String(data.get("beach") ?? ""),
      capturedOn: String(data.get("date") ?? ""),
      contentType: file.type,
      size: file.size,
      caption: String(data.get("caption") ?? ""),
    });
    if (!draft.ok) {
      setPhase({ step: "error", message: draft.error });
      return;
    }

    if (draft.status === "draft") {
      setPhase({ step: "working", label: "Uploading…" });
      try {
        const response = await fetch(`/api/upload/${id}`, {
          method: "PUT", headers: { "Content-Type": file.type }, body: file,
        });
        if (!response.ok && response.status !== 409) throw new Error("Upload failed");
      } catch {
        setPhase({ step: "error", message: "Upload failed. Check your connection and try again." });
        return;
      }
    }

    setPhase({ step: "working", label: "Publishing…" });
    const published = await publishAction(id);
    if (!published.ok) {
      setPhase({ step: "error", message: published.error });
      return;
    }
    pendingId.current = null;
    form.reset();
    setPhase({ step: "done", id, already: published.result === "already_published" });
  }

  const busy = phase.step === "working";

  return (
    <form
      className="panel stack"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(e.currentTarget);
      }}
      aria-describedby="upload-status"
    >
      <label>
        Photo or short clip
        <input
          type="file"
          name="file"
          accept={ACCEPTED_TYPES.join(",")}
          required
          disabled={busy}
          onChange={() => {
            pendingId.current = null;
            setPhase({ step: "idle" });
          }}
        />
      </label>
      <label>
        Beach
        <select name="beach" defaultValue="" required>
          <option value="" disabled>
            Choose a beach
          </option>
          {beaches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Date you shot it
        <input type="date" name="date" defaultValue={today} max={today} required />
      </label>
      <label>
        Caption (optional)
        <textarea name="caption" maxLength={MAX_CAPTION} />
      </label>
      <button type="submit" disabled={busy}>
        {phase.step === "error" ? "Try again" : "Upload and publish"}
      </button>
      <div id="upload-status" role="status" aria-live="polite">
        {phase.step === "working" ? (
          <div className="notice upload-progress">
            <p>{phase.label}</p>
            <progress aria-label={phase.label} />
          </div>
        ) : null}
        {phase.step === "error" ? <p className="error">{phase.message}</p> : null}
        {phase.step === "done" ? (
          <p className="ok">
            {phase.already ? "Already published." : "Published."} <Link href={`/media/${phase.id}`}>View it</Link>
          </p>
        ) : null}
      </div>
    </form>
  );
}
