import sharp from "sharp";
import { openPhotoInput } from "../media/photo-input.ts";
import { MAX_AVATAR_INPUT_BYTES } from "./rules.ts";

const EDGE = 512;
const MAX_PIXELS = 24_000_000;
const MAX_BYTES = 100_000;
export async function renderAvatar(source: Uint8Array, contentType: string) {
  if (source.byteLength > MAX_AVATAR_INPUT_BYTES) throw new Error("Avatar input too large");
  const photo = await openPhotoInput(source, contentType, MAX_PIXELS);
  const { data, info } = await photo
    .rotate()
    .resize(EDGE, EDGE, { fit: "cover", position: "centre" })
    .toColourspace("srgb")
    .raw()
    .timeout({ seconds: 5 })
    .toBuffer({ resolveWithObject: true });
  for (const quality of [80, 60, 40, 25]) {
    const bytes = await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
      .webp({ quality, alphaQuality: quality })
      .timeout({ seconds: 3 })
      .toBuffer();
    if (bytes.length <= MAX_BYTES) return bytes;
  }
  throw new Error("Avatar output too large");
}
