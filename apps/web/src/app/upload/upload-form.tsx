"use client";

import { useTranslations } from "@/lib/i18n/client";
import Link from "next/link";
import { useRef, useState } from "react";
import { createDraftAction, publishAction } from "@/app/actions/media";
import { loginPath } from "@/lib/auth-links";
import { messageParts, type MessageKey } from "@/lib/i18n/messages";
import type { Beach } from "@/lib/beaches";
import { ACCEPTED_TYPES, MAX_CAPTION, MAX_CLIP_SECONDS, checkUpload, todayLocalIso } from "@/lib/media/rules";

type Phase =
  | { step: "idle" }
  | { step: "working"; label: MessageKey }
  | { step: "error"; message: MessageKey }
  | { step: "done"; id: string; already: boolean; earlierDetails: boolean };

const FILE_MESSAGES: ReadonlySet<MessageKey> = new Set<MessageKey>(["choosePhotoClip", "uploadType", "uploadEmpty", "uploadPhotoSize", "uploadClipSize", "clipTooLong", "clipUnreadable"]);

// The server's "sign in again" answers. Sign-in opens in a new tab, so this form keeps the chosen file, beach, date and
// caption, and Try again then resumes the same private draft.
const SIGN_IN_MESSAGES: ReadonlySet<MessageKey> = new Set<MessageKey>(["uploadSignIn", "publishSignIn"]);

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
  const t = useTranslations();
  const [phase, setPhase] = useState<Phase>({ step: "idle" });
  // One id per chosen file, so every retry targets the same record.
  const pendingId = useRef<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [today] = useState(() => todayLocalIso());

  async function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    const file = data.get("file");
    if (!(file instanceof File) || file.size === 0) {
      setPhase({ step: "error", message: "choosePhotoClip" });
      fileInput.current?.focus();
      return;
    }
    const check = checkUpload(file);
    if (!check.ok) {
      setPhase({ step: "error", message: check.message });
      fileInput.current?.focus();
      return;
    }
    if (check.kind === "clip") {
      setPhase({ step: "working", label: "checkingClip" });
      const seconds = await clipSeconds(file);
      // Browsers may round up the final AAC frame in MP4/MOV.
      // The server verifies the presented timeline against exactly 20 seconds.
      const clientLimit = MAX_CLIP_SECONDS + (file.type === "video/webm" ? 0 : 0.128);
      if (Number.isFinite(seconds) && seconds > clientLimit) {
        setPhase({ step: "error", message: "clipTooLong" });
        return;
      }
    }

    const id = pendingId.current ?? crypto.randomUUID();
    pendingId.current = id;

    setPhase({ step: "working", label: "savingDetails" });
    // Both server steps can reject when the server or the connection is gone (a refused connection, a
    // 5xx). The page must come back from that: the file stays chosen and the button offers a retry.
    let draft: Awaited<ReturnType<typeof createDraftAction>>;
    try {
      draft = await createDraftAction({
        id,
        beachId: String(data.get("beach") ?? ""),
        capturedOn: String(data.get("date") ?? ""),
        contentType: file.type,
        size: file.size,
        caption: String(data.get("caption") ?? ""),
      });
    } catch {
      setPhase({ step: "error", message: "uploadUnreachable" });
      return;
    }
    if (!draft.ok) {
      setPhase({ step: "error", message: draft.error });
      return;
    }

    if (draft.status === "draft") {
      setPhase({ step: "working", label: "uploading" });
      try {
        const response = await fetch(`/api/upload/${id}`, {
          method: "PUT", headers: { "Content-Type": file.type }, body: file,
        });
        if (response.status === 413) {
          setPhase({ step: "error", message: check.kind === "clip" ? "uploadClipSize" : "uploadPhotoSize" });
          return;
        }
        if (response.status === 507) {
          // A new account's failed first capture still counts: say what to do, not "storage full".
          const firstCapture = response.headers.get("x-beachhero-reason") === "first-capture";
          setPhase({ step: "error", message: firstCapture ? "uploadFirstCapture" : "uploadNoRoom" });
          return;
        }
        if (response.status === 429) {
          setPhase({ step: "error", message: "uploadBusy" });
          return;
        }
        if (response.status === 408) {
          setPhase({ step: "error", message: "uploadTooSlow" });
          return;
        }
        if (response.status === 503) {
          setPhase({ step: "error", message: "uploadServerBusy" });
          return;
        }
        if (!response.ok && response.status !== 409) throw new Error("Upload failed");
      } catch {
        setPhase({ step: "error", message: "uploadNetworkFailed" });
        return;
      }
    }

    setPhase({ step: "working", label: "publishing" });
    let published: Awaited<ReturnType<typeof publishAction>>;
    try {
      published = await publishAction(id);
    } catch {
      // The upload is saved as a draft: a retry resumes it with the same id.
      setPhase({ step: "error", message: "uploadUnreachable" });
      return;
    }
    if (!published.ok) {
      setPhase({ step: "error", message: published.error });
      return;
    }
    pendingId.current = null;
    form.reset();
    setPhase({ step: "done", id, already: published.result === "already_published", earlierDetails: draft.earlierDetails === true });
  }

  const busy = phase.step === "working";
  // These messages are about the chosen file; the others (server busy, sign in again) are not.
  const fieldError = phase.step === "error" && FILE_MESSAGES.has(phase.message);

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
        {t("fileLabel")}
        <input
          type="file"
          name="file"
          accept={ACCEPTED_TYPES.join(",")}
          required
          disabled={busy}
          ref={fileInput}
          aria-invalid={fieldError || undefined}
          aria-describedby={fieldError ? "upload-error" : undefined}
          onChange={(event) => {
            pendingId.current = null;
            // A type or size the server would refuse is said now, next to the field, not after Upload is pressed.
            const file = event.currentTarget.files?.[0];
            const check = file ? checkUpload(file) : null;
            setPhase(check && !check.ok ? { step: "error", message: check.message } : { step: "idle" });
          }}
        />
      </label>
      <label>
        {t("beach")}
        <select name="beach" defaultValue="" required>
          <option value="" disabled>
            {t("chooseBeach")}
          </option>
          {beaches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("captureDate")}
        <input type="date" name="date" defaultValue={today} max={today} required />
      </label>
      <label>
        {t("optionalCaption")}
        <textarea name="caption" maxLength={MAX_CAPTION} />
      </label>
      <p className="muted">{t("publicCopyNotice")}</p>
      <button type="submit" disabled={busy}>
        {phase.step === "error" && !fieldError ? t("tryAgain") : t("uploadPublish")}
      </button>
      <div id="upload-status" role="status" aria-live="polite">
        {phase.step === "working" ? (
          <div className="notice upload-progress">
            <p>{t(phase.label)}</p>
            <progress aria-label={t(phase.label)} />
          </div>
        ) : null}
        {phase.step === "error" ? <p className="error" id="upload-error">{SIGN_IN_MESSAGES.has(phase.message) ? messageParts(t("uploadSessionEnded"), {
          signIn: <a key="signIn" href={loginPath("/upload")} target="_blank" rel="noopener">{t("signInNewTab")}</a>, tryAgain: t("tryAgain"),
        }) : t(phase.message, { seconds: MAX_CLIP_SECONDS })}</p> : null}
        {phase.step === "done" ? (
          <p className="ok">
            {phase.earlierDetails ? t("alreadyPublishedEarlierDetails") : phase.already ? t("alreadyPublished") : t("publishedNotice")} <Link href={`/media/${phase.id}`}>{t("viewPublished")}</Link>
          </p>
        ) : null}
      </div>
    </form>
  );
}
