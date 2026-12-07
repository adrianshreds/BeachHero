const READ_TIMEOUT_MS = 15_000;

export async function readProfileBody(stream: ReadableStream<Uint8Array>, maxBytes: number) {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let expired = false;
  const timeout = setTimeout(() => {
    expired = true;
    void reader.cancel().catch(() => undefined);
  }, READ_TIMEOUT_MS);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (expired) return { error: "timeout" } as const;
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => undefined);
        return { error: "too_large" } as const;
      }
      chunks.push(value);
    }
    return size ? { bytes: Buffer.concat(chunks, size) } as const : { error: "empty" } as const;
  } finally {
    clearTimeout(timeout);
    reader.releaseLock();
  }
}
