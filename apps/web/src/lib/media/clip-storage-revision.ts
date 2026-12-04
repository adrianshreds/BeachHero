import { randomUUID } from "node:crypto";
import { pinnedFetch } from "../loopback-policy.ts";
import { isUuid, MAX_UPLOAD_BYTES } from "./rules.ts";

export type StoredClip = {
  object_id: string;
  object_version: string;
  object_etag: string;
  object_size: number;
  storage_path: string;
  content_type: string;
};

function strongTag(value: string) {
  const quoted = value.startsWith('"') ? value : `"${value}"`;
  return /^"[!#-~]{1,128}"$/.test(quoted) && !value.startsWith("W/") ? quoted : null;
}

function versionUrl(origin: string, path: string, version: string) {
  const url = new URL(`/storage/v1/object/authenticated/media/${path.split("/").map(encodeURIComponent).join("/")}`, origin);
  url.searchParams.set("versionId", version);
  return url;
}

async function readExactBytes(response: Response, size: number) {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const bytes = Buffer.alloc(size);
  let received = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return received === size ? bytes : null;
      if (value.length > size - received) return null;
      bytes.set(value, received);
      received += value.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function absentRevision(response: Response) {
  const length = Number(response.headers.get("content-length"));
  if (response.status === 400 && response.headers.get("content-type")?.startsWith("application/json") &&
      Number.isSafeInteger(length) && length > 0 && length <= 1024) {
    const bytes = await readExactBytes(response, length);
    if (!bytes) return false;
    const detail = JSON.parse(bytes.toString("utf8"));
    return detail?.code === "NoSuchKey" && String(detail?.statusCode) === "404";
  }
  await response.body?.cancel();
  return response.status === 404;
}

export async function readClipRevision(
  origin: string, key: string, accessToken: string, object: StoredClip,
  signal: AbortSignal, transport: typeof fetch = fetch,
) {
  const size = object.object_size;
  const tag = typeof object.object_etag === "string" && strongTag(object.object_etag);
  if (!tag || !isUuid(object.object_id) || !isUuid(object.object_version) ||
      !Number.isSafeInteger(size) || size < 1 || size > MAX_UPLOAD_BYTES) return null;
  const get = pinnedFetch(origin, transport);
  const headers = { apikey: key, authorization: `Bearer ${accessToken}`, "cache-control": "no-cache", "accept-encoding": "identity" };

  // An older API or intermediary might ignore versionId. The same authenticated
  // endpoint must refuse a nonexistent revision before using its versioned read.
  const missing = await get(versionUrl(origin, object.storage_path, randomUUID()), { headers, signal });
  if (!await absentRevision(missing)) return null;

  const response = await get(versionUrl(origin, object.storage_path, object.object_version), {
    headers: { ...headers, "if-match": tag }, signal,
  });
  const encoding = response.headers.get("content-encoding");
  if (response.status !== 200 || response.headers.get("etag") !== tag ||
      (encoding !== null && encoding !== "identity") || response.headers.get("content-length") !== String(size) ||
      response.headers.get("content-type")?.split(";")[0] !== object.content_type || !response.body) {
    await response.body?.cancel();
    return null;
  }
  return readExactBytes(response, size);
}
