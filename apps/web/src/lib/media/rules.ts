// Pure validation shared by the browser upload form, server actions and tests.
// The database enforces the same rules; these exist to give clear messages early.

export type MediaKind = "photo" | "clip";

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_CLIP_SECONDS = 20;
export const MAX_CAPTION = 280;

const TYPES: Record<string, { kind: MediaKind; ext: string }> = {
  "image/jpeg": { kind: "photo", ext: "jpg" },
  "image/png": { kind: "photo", ext: "png" },
  "image/webp": { kind: "photo", ext: "webp" },
  "video/mp4": { kind: "clip", ext: "mp4" },
  "video/webm": { kind: "clip", ext: "webm" },
  "video/quicktime": { kind: "clip", ext: "mov" },
};

export const ACCEPTED_TYPES = Object.keys(TYPES);

export function mediaTypeInfo(contentType: string): { kind: MediaKind; ext: string } | null {
  return Object.prototype.hasOwnProperty.call(TYPES, contentType) ? TYPES[contentType] : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function storagePathFor(ownerId: string, mediaId: string, ext: string): string {
  return `${ownerId}/${mediaId}.${ext}`;
}

const BEACH_ID = /^[a-z0-9-]{2,40}$/;

export function isBeachId(value: unknown): value is string {
  return typeof value === "string" && BEACH_ID.test(value);
}

/** YYYY-MM-DD, a real calendar date, from 2000-01-01 up to one day after `today`. */
export function parseCaptureDate(value: unknown, today: Date = new Date()): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  if (y < 2000) return null;
  const limit = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1);
  if (date.getTime() > limit) return null;
  return value;
}

export function todayLocalIso(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function normalizeCaption(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_CAPTION);
}

export type UploadCheck =
  | { ok: true; kind: MediaKind; ext: string }
  | { ok: false; message: string };

export function checkUpload(file: { type: string; size: number }): UploadCheck {
  const info = mediaTypeInfo(file.type);
  if (!info) return { ok: false, message: "Use a JPEG, PNG or WebP photo, or an MP4, WebM or MOV clip." };
  if (file.size <= 0) return { ok: false, message: "That file is empty." };
  if (file.size > MAX_UPLOAD_BYTES) return { ok: false, message: "Files must be 50 MB or smaller." };
  return { ok: true, ...info };
}

export const REPORT_REASONS = [
  { value: "not_surf", label: "Not surf photo or clip" },
  { value: "privacy", label: "Privacy concern" },
  { value: "inappropriate", label: "Inappropriate" },
  { value: "spam", label: "Spam" },
  { value: "other", label: "Something else" },
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number]["value"];

export function isReportReason(value: unknown): value is ReportReason {
  return REPORT_REASONS.some((r) => r.value === value);
}

/** Only same-site relative paths are allowed as post-sign-in destinations. */
export function safeNextPath(value: unknown): string {
  if (typeof value !== "string") return "/";
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  if (Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return "/";
  return value;
}
