// A cheap look at the first bytes of an upload, before anything expensive runs. It only rejects
// files that cannot be what they claim to be; real decoding still decides everything else.
const ascii = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));

export function looksLikeMedia(contentType: string, head: Uint8Array): boolean {
  switch (contentType) {
    case "image/jpeg":
      return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case "image/png":
      return head[0] === 0x89 && ascii(head, 1, 4) === "PNG";
    case "image/webp":
      return ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP";
    case "video/webm":
      return head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    case "video/mp4":
    case "video/quicktime":
      // An ISO/QuickTime file is a sequence of boxes: size (4 bytes), then a four-letter type.
      return head.length >= 8 && /^(ftyp|moov|mdat|free|skip|wide|pnot)$/.test(ascii(head, 4, 8));
    default:
      return false;
  }
}

/** The first `length` bytes of a response body, then the body is cancelled. */
export async function readHead(response: Response, length = 16): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < length) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const out = new Uint8Array(Math.min(total, length));
  let offset = 0;
  for (const chunk of chunks) {
    const take = Math.min(chunk.byteLength, out.length - offset);
    if (take <= 0) break;
    out.set(chunk.subarray(0, take), offset);
    offset += take;
  }
  return out;
}
