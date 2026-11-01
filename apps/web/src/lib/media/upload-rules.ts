/** Matches `media-private` / `media-public` bucket limits in HERO-5 migrations. */
export const MEDIA_MAX_BYTES = 52_428_800; // 50 MiB

export const MEDIA_ALLOWED_MIME = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "video/quicktime",
] as const;

export type MediaAllowedMime = (typeof MEDIA_ALLOWED_MIME)[number];

export const MEDIA_PRIVATE_BUCKET = "media-private";
export const MEDIA_PUBLIC_BUCKET = "media-public";

export const MIME_TO_EXT: Record<MediaAllowedMime, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
};

export type MediaValidationOk = {
  ok: true;
  mime: MediaAllowedMime;
  mediaType: "photo" | "video";
};

export type MediaValidationErr = {
  ok: false;
  message: string;
};

export type MediaValidationResult = MediaValidationOk | MediaValidationErr;

export function isAllowedMime(value: string): value is MediaAllowedMime {
  return (MEDIA_ALLOWED_MIME as readonly string[]).includes(value);
}

export function mediaTypeForMime(mime: MediaAllowedMime): "photo" | "video" {
  return mime.startsWith("video/") ? "video" : "photo";
}

/**
 * Client + server file gate. Rejects untrusted type claims and oversize files.
 * Capture times must come from the photographer form — never treat EXIF as proof.
 */
export function validateMediaFile(input: {
  mimeType: string;
  sizeBytes: number;
  fileName?: string;
}): MediaValidationResult {
  const mime = input.mimeType.trim().toLowerCase();
  if (!isAllowedMime(mime)) {
    return {
      ok: false,
      message:
        "Unsupported file type. Use JPEG, PNG, WebP, MP4, or QuickTime (MOV).",
    };
  }
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) {
    return { ok: false, message: "File is empty or unreadable." };
  }
  if (input.sizeBytes > MEDIA_MAX_BYTES) {
    return {
      ok: false,
      message: `File is too large. Maximum size is ${Math.floor(MEDIA_MAX_BYTES / (1024 * 1024))} MB.`,
    };
  }
  return {
    ok: true,
    mime,
    mediaType: mediaTypeForMime(mime),
  };
}

/**
 * Storage path convention from HERO-5: `{user_id}/{yyyy}/{uuid}.ext`
 * First folder must equal auth.uid() for Storage RLS.
 */
export function buildPrivateMediaPath(input: {
  photographerId: string;
  mediaId: string;
  mime: MediaAllowedMime;
  uploadedAt?: Date;
}): string {
  const year = (input.uploadedAt ?? new Date()).getUTCFullYear();
  const ext = MIME_TO_EXT[input.mime];
  return `${input.photographerId}/${year}/${input.mediaId}.${ext}`;
}

export function assertOwnedStoragePath(
  photographerId: string,
  storagePath: string,
): boolean {
  return storagePath.startsWith(`${photographerId}/`);
}
