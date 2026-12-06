import sharp from "sharp";

// One decode per rendition at a time, without libvips keeping decoded pixels around.
sharp.concurrency(1);
sharp.cache(false);

// libvips picks a decoder from the bytes, so only the three upload formats stay loadable.
// This is process-wide and limited to in-memory input.
sharp.block({ operation: ["VipsForeignLoad"] });
sharp.unblock({
  operation: ["VipsForeignLoadJpegBuffer", "VipsForeignLoadPngBuffer", "VipsForeignLoadWebpBuffer"],
});

const FORMATS = new Map([["image/jpeg", "jpeg"], ["image/png", "png"], ["image/webp", "webp"]]);

/** Covers 48 MP camera files. Larger images are refused before decoding. */
export const MAX_INPUT_PIXELS = 64_000_000;

export class PhotoResolutionError extends Error {}

/** Only an approved in-memory decoder can open user-supplied bytes. */
export async function openPhotoInput(source: Uint8Array, contentType: string, maxPixels: number) {
  const expected = FORMATS.get(contentType);
  if (!expected) throw new Error("Unsupported photo content type");
  const image = sharp(source, { limitInputPixels: maxPixels, failOn: "error", sequentialRead: true });
  const { format } = await image.metadata().catch((error: unknown) => {
    if (error instanceof Error && error.message === "Input image exceeds pixel limit") {
      throw new PhotoResolutionError(error.message);
    }
    throw error;
  });
  if (format !== expected) throw new Error("Photo bytes do not match the stored content type");
  return image;
}
