const zero = BigInt(0);
const one = BigInt(1);
const nanos = BigInt(1_000_000_000);

export function toNanoseconds(units: bigint, timescale: bigint) {
  return units <= zero ? zero : (units * nanos + timescale - one) / timescale;
}

function* boxes(bytes: Buffer, start: number, end: number) {
  for (let at = start, count = 0; at < end; count++) {
    if (end - at < 8 || count === 10_000) throw new Error("Invalid movie boxes");
    const size = bytes.readUInt32BE(at);
    const extended = size === 1;
    if (extended && end - at < 16) throw new Error("Truncated extended box");
    const length = extended ? Number(bytes.readBigUInt64BE(at + 8)) : size || end - at;
    const head = extended ? 16 : 8;
    if (length < head || length > end - at) throw new Error("Invalid movie box size");
    yield { type: bytes.toString("ascii", at + 4, at + 8), start: at + head, end: at + length };
    at += length;
  }
}

function movieDuration(bytes: Buffer) {
  const movie = [...boxes(bytes, 0, bytes.length)].find((box) => box.type === "moov");
  if (!movie) throw new Error("Missing movie");
  const children = [...boxes(bytes, movie.start, movie.end)];
  const header = children.find((box) => box.type === "mvhd");
  if (!header) throw new Error("Missing movie header");

  function clock(box: { start: number; end: number }, movieHeader: boolean) {
    const version = bytes[box.start];
    if (version !== 0 && version !== 1) throw new Error("Unknown movie clock version");
    const offset = box.start + (movieHeader ? 16 : 20) + (version === 1 ? 8 : 0);
    const length = version === 1 ? 8 : 4;
    if (offset + length > box.end) throw new Error("Truncated movie clock");
    const ticks = version === 1 ? bytes.readBigUInt64BE(offset) : BigInt(bytes.readUInt32BE(offset));
    return { offset, ticks };
  }
  const { offset, ticks } = clock(header, true);
  const scale = BigInt(bytes.readUInt32BE(offset - 4));
  if (scale === zero) throw new Error("Invalid movie timescale");
  let longest = ticks;
  for (const track of children.filter((box) => box.type === "trak")) {
    const timing = [...boxes(bytes, track.start, track.end)].find((box) => box.type === "tkhd");
    if (!timing) throw new Error("Missing track header");
    const { ticks: length } = clock(timing, false);
    if (length > longest) longest = length;
  }
  // A fragmented recording can have zero header durations. Packet timing
  // supplies the measured length in that case.
  return toNanoseconds(longest, scale);
}

function vint(bytes: Buffer, start: number, end: number, id: boolean) {
  let width = 1;
  let bit = 0x80;
  while (!(bytes[start] & bit) && bit > 1) {
    width++;
    bit >>= 1;
  }
  if (!(bytes[start] & bit) || start + width > end || (id && width > 4)) throw new Error("Invalid EBML integer");
  let value = BigInt(id ? bytes[start] : bytes[start] & (bit - 1));
  for (let index = start + 1; index < start + width; index++) value = (value << BigInt(8)) + BigInt(bytes[index]);
  const unknown = !id && value === (one << BigInt(7 * width)) - one;
  return { value, end: start + width, unknown };
}

function* elements(bytes: Buffer, start: number, end: number) {
  for (let at = start, count = 0; at < end; count++) {
    if (count === 10_000) throw new Error("Too many WebM headers");
    const name = vint(bytes, at, end, true);
    const size = vint(bytes, name.end, end, false);
    if (!size.unknown && size.value > BigInt(end - size.end)) throw new Error("Truncated EBML element");
    const next = size.unknown ? end : size.end + Number(size.value);
    yield { id: Number(name.value), start: size.end, end: next };
    at = next;
  }
}

function floatNanoseconds(value: number, scale: bigint) {
  if (!Number.isFinite(value) || value <= 0) throw new Error("Invalid WebM duration");
  const storage = Buffer.alloc(8);
  storage.writeDoubleBE(value);
  const bits = storage.readBigUInt64BE();
  const exponent = Number((bits >> BigInt(52)) & BigInt(2047));
  const mantissa = (bits & ((one << BigInt(52)) - one)) + (exponent ? one << BigInt(52) : zero);
  const shift = (exponent || 1) - 1075;
  const scaled = mantissa * scale;
  if (shift >= 0) return scaled << BigInt(shift);
  const divisor = one << BigInt(-shift);
  return (scaled + divisor - one) / divisor;
}

function webmDuration(bytes: Buffer) {
  const root = elements(bytes, 0, bytes.length);
  const header = root.next().value;
  if (!header || header.id !== 0x1a45dfa3) throw new Error("Missing WebM header");
  const docType = [...elements(bytes, header.start, header.end)].find(({ id }) => id === 0x4282);
  if (!docType || bytes.toString("ascii", docType.start, docType.end) !== "webm") throw new Error("Not a WebM document");
  for (const segment of root) {
    if (segment.id !== 0x18538067) continue;
    for (const info of elements(bytes, segment.start, segment.end)) {
      if (info.id !== 0x1549a966) continue;
      let scale = BigInt(1_000_000);
      let duration: number | undefined;
      for (const field of elements(bytes, info.start, info.end)) {
        const length = field.end - field.start;
        if (field.id === 0x2ad7b1) {
          if (length < 1 || length > 8) throw new Error("Invalid WebM timestamp scale");
          scale = zero;
          for (let at = field.start; at < field.end; at++) scale = (scale << BigInt(8)) + BigInt(bytes[at]);
        } else if (field.id === 0x4489) {
          if (length !== 4 && length !== 8) throw new Error("Invalid WebM duration field");
          duration = length === 4 ? bytes.readFloatBE(field.start) : bytes.readDoubleBE(field.start);
        }
      }
      if (scale <= zero) throw new Error("Invalid WebM timescale");
      // MediaRecorder files commonly omit the Duration element.
      return duration === undefined ? zero : floatNanoseconds(duration, scale);
    }
  }
  throw new Error("Missing WebM segment info");
}

export function declaredClipDuration(bytes: Buffer, movie: boolean) {
  return movie ? movieDuration(bytes) : webmDuration(bytes);
}
