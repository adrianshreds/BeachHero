import { encodePublicClip, measureClip } from "./clip-duration.ts";
import { MAX_INPUT_PIXELS, openPhotoInput, PhotoResolutionError } from "./photo-input.ts";
import { checkUpload } from "./rules.ts";

export type RenditionResult =
  | { ok: true; bytes: Buffer; durationNs: number | null }
  | { ok: false; reason: "too_long" | "unreadable" | "photo_unreadable" | "photo_resolution" | "temporary" };

export async function makePublicRendition(
  source: Buffer, contentType: string, signal?: AbortSignal, legacy = false,
): Promise<RenditionResult> {
  const check = checkUpload({ type: contentType, size: source.length });
  if (!check.ok) return { ok: false, reason: "temporary" };

  if (check.kind === "clip") {
    const measured = await measureClip(source, contentType, signal, legacy);
    if (!measured.ok) return measured;
    const bytes = await encodePublicClip(source, contentType, measured.nanoseconds, signal);
    if (!bytes || signal?.aborted) return { ok: false, reason: "temporary" };
    const output = await measureClip(bytes, "video/mp4", signal, legacy);
    if (!output.ok) return { ok: false, reason: "temporary" };
    return { ok: true, bytes, durationNs: measured.nanoseconds };
  }

  try {
    const image = await openPhotoInput(source, contentType, MAX_INPUT_PIXELS);
    // Sharp omits all source metadata by default. Bake camera orientation into
    // the pixels and keep transparency. The size cap also bounds the output.
    const bytes = await image.autoOrient().resize({
      width: 4096, height: 4096, fit: "inside", withoutEnlargement: true,
    }).webp({ quality: 90 }).timeout({ seconds: 15 }).toBuffer();
    if (signal?.aborted || !checkUpload({ type: "image/webp", size: bytes.length }).ok) {
      return { ok: false, reason: "temporary" };
    }
    return { ok: true, bytes, durationNs: null };
  } catch (error) {
    return { ok: false, reason: error instanceof PhotoResolutionError ? "photo_resolution" : "photo_unreadable" };
  }
}
