// Pure validation shared by the browser upload form, server actions and tests.
// The database enforces the same rules; these exist to give clear messages early.

export type MediaKind = "photo" | "clip";

export const MAX_PHOTO_BYTES = 50 * 1024 * 1024;
export const MAX_CLIP_BYTES = 150_000_000;

export function uploadByteLimit(kind: MediaKind) {
  return kind === "clip" ? MAX_CLIP_BYTES : MAX_PHOTO_BYTES;
}
export const MAX_CLIP_SECONDS = 20;
/** Drafts nobody published are deleted this many days after they were started (deploy/media draft-expiry timer). */
export const DRAFT_RETENTION_DAYS = 7;
/** Published captures are deleted this many days after publication (deploy/media media-expiry timer). For copy only:
 *  the database (beachhero_private.upload_limits.published_retention_days, public.media.expires_at) decides. */
export const PUBLISHED_RETENTION_DAYS = 30;
/** The longest any backup keeps a deleted capture (Hostinger: 2 daily + 2 weekly VPS backups, about 2 weeks;
 *  pgBackRest: up to 4 fulls within 28 days). Stated on /privacy as an upper bound. */
export const BACKUP_RETENTION_DAYS = 30;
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
  | { ok: false; message: "uploadType" | "uploadEmpty" | "uploadPhotoSize" | "uploadClipSize" };

export function checkUpload(file: { type: string; size: number }): UploadCheck {
  const info = mediaTypeInfo(file.type);
  if (!info) return { ok: false, message: "uploadType" };
  if (!Number.isSafeInteger(file.size) || file.size <= 0) return { ok: false, message: "uploadEmpty" };
  if (file.size > uploadByteLimit(info.kind)) {
    return { ok: false, message: info.kind === "clip" ? "uploadClipSize" : "uploadPhotoSize" };
  }
  return { ok: true, ...info };
}

export const REPORT_REASONS = [
  "not_surf", "privacy", "inappropriate", "spam", "other",
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number];

export function isReportReason(value: unknown): value is ReportReason {
  return REPORT_REASONS.some((reason) => reason === value);
}

/** Only same-site relative paths are allowed as post-sign-in destinations. */
export function safeNextPath(value: unknown): string {
  if (typeof value !== "string") return "/";
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  if (Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return "/";
  return value;
}
