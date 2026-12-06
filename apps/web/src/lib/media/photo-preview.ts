/**
 * Small landing renditions of published photos, made on request and kept only in server
 * memory. Callers MUST authorize the visitor before every call, including cache hits.
 */
import sharp from "sharp";
import { openPhotoInput } from "./photo-input.ts";

export const PREVIEW_SIZES = {
  card: { edge: 720, maxBytes: 100_000 },
  lead: { edge: 1280, maxBytes: 220_000 },
} as const;
export type PreviewSize = keyof typeof PREVIEW_SIZES;

export function isPreviewSize(value: string): value is PreviewSize {
  return Object.hasOwn(PREVIEW_SIZES, value);
}

/** Covers 48 MP camera files; larger images are refused before decoding. */
export const MAX_INPUT_PIXELS = 64_000_000;

/**
 * Returns WebP no larger than the size's edge and byte bounds, with orientation applied and metadata removed.
 * Throws unless the bytes are a JPEG, PNG or WebP that matches the stored content type.
 */
export async function renderPreview(source: Uint8Array, size: PreviewSize, contentType: string): Promise<Buffer> {
  const { edge, maxBytes } = PREVIEW_SIZES[size];
  const image = await openPhotoInput(source, contentType, MAX_INPUT_PIXELS);
  const { data, info } = await image
    .rotate()
    .resize(edge, edge, { fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb")
    .raw()
    .timeout({ seconds: 10 })
    .toBuffer({ resolveWithObject: true });
  const raw = { raw: { width: info.width, height: info.height, channels: info.channels } };

  // Lower quality first, then dimensions, until the byte bound holds.
  for (let box: number = edge; box >= 160; box = Math.floor(box * 0.7)) {
    for (const quality of [74, 55, 36]) {
      const output = await sharp(data, raw)
        .resize(box, box, { fit: "inside", withoutEnlargement: true })
        .webp({ quality })
        .toBuffer();
      if (output.length <= maxBytes) return output;
    }
  }
  throw new Error("Could not fit the photo preview within its byte limit");
}

type Limits = { maxBytes: number; ttlMs: number; maxActive: number; maxQueued: number; now?: () => number };

/**
 * Bounds the work and memory previews can take: a few renditions run at once, a few wait,
 * identical requests share one run, and finished bytes expire.
 */
export function createPreviewStore({ maxBytes, ttlMs, maxActive, maxQueued, now = Date.now }: Limits) {
  const cached = new Map<string, { bytes: Buffer; expires: number }>();
  const pending = new Map<string, Promise<Buffer>>();
  const waiting: (() => void)[] = [];
  let active = 0;
  let held = 0;

  function drop(key: string) {
    held -= cached.get(key)?.bytes.length ?? 0;
    cached.delete(key);
  }

  async function run(key: string, produce: () => Promise<Buffer>) {
    if (active >= maxActive) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      const bytes = await produce();
      drop(key);
      cached.set(key, { bytes, expires: now() + ttlMs });
      held += bytes.length;
      // Maps iterate in insertion order, so the least recently used entry goes first.
      for (const oldest of cached.keys()) {
        if (held <= maxBytes) break;
        drop(oldest);
      }
      return bytes;
    } finally {
      pending.delete(key);
      // A finished run hands its slot straight to the next waiter.
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  }

  /** Resolves to null when too much work is already waiting. */
  return async function get(key: string, produce: () => Promise<Buffer>): Promise<Buffer | null> {
    for (const [name, entry] of cached) if (entry.expires <= now()) drop(name);
    const hit = cached.get(key);
    if (hit) {
      cached.delete(key);
      cached.set(key, hit);
      return hit.bytes;
    }
    const running = pending.get(key);
    if (running) return running;
    if (active >= maxActive && waiting.length >= maxQueued) return null;
    const started = run(key, produce);
    pending.set(key, started);
    return started;
  };
}

export const photoPreviews = createPreviewStore({
  maxBytes: 24_000_000, ttlMs: 10 * 60_000, maxActive: 2, maxQueued: 24,
});
