// Local, immutable media files on the server's own disk. No other service holds them and no URL
// to them is ever issued: every read is a fresh request the app has already authorized.
//
//   <root>/originals/<aa>/<id>     the uploaded clip or photo (private, never public)
//   <root>/renditions/<aa>/<id>    the sanitized public copy
//   <root>/quarantine/<kind>/<id>  a hidden item's files, out of the live tree
//   <root>/tmp/<random>            uploads in progress, on the same filesystem so a rename is atomic
//
// <id> is a UUID the app generated; <aa> is its first two characters. Nothing a person typed is ever
// joined into a path. Files are written once, flushed, then linked into place, so a crash leaves an
// invisible temp file and never a half-written object. This module never touches the database: the
// caller records the returned size and entity tag, and a sweeper removes files no row accepted.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readdir, rename, stat, unlink, link, lstat } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { isUuid } from "../media/rules.ts";

export type ObjectKind = "original" | "rendition";
export type StoredFile = { id: string; size: number; /** Quoted strong SHA-256 entity tag. */ etag: string };
export type Expected = { size: number; etag?: string; contentType?: string };
/** `quarantined: true` also reads a hidden item's file from quarantine (a moderator's review). The
 *  caller must already have authorized that audience; by default a quarantined file is not found. */
export type ReadOptions = { quarantined?: boolean };
export type ByteRange = { start: number; end: number };

export class ObjectExists extends Error {
  constructor() { super("The object already exists"); this.name = "ObjectExists"; }
}
export class ObjectTooLarge extends Error {
  constructor() { super("The object is larger than allowed"); this.name = "ObjectTooLarge"; }
}
export class ObjectSizeMismatch extends Error {
  constructor() { super("The object does not have the declared size"); this.name = "ObjectSizeMismatch"; }
}

export interface ObjectStore {
  /** Streams to a temp file, enforces `maxBytes` and `expectedSize`, hashes, flushes and links it into
   *  place. Refuses an id that exists (ObjectExists). Leaves nothing behind on any failure. */
  put(kind: ObjectKind, id: string, body: ReadableStream<Uint8Array>,
    options: { maxBytes: number; expectedSize?: number; signal?: AbortSignal }): Promise<StoredFile>;
  /** The size on disk, or null when absent (or not a regular file). */
  stat(kind: ObjectKind, id: string, options?: ReadOptions): Promise<{ size: number } | null>;
  /** A 200 or 206 Response with content-length, content-range, etag and content-type, or 404 when the
   *  file is absent, replaced or a different size from `expect.size`. Aborting `signal` closes the file. */
  open(kind: ObjectKind, id: string, expect: Expected, range: ByteRange | null, signal: AbortSignal,
    options?: ReadOptions): Promise<Response>;
  /** The whole file, only when its size is `expect.size` and it hashes to `expect.etag` when given. */
  readAll(kind: ObjectKind, id: string, expect: Expected, signal: AbortSignal, options?: ReadOptions): Promise<Buffer | null>;
  /** Idempotent. Also removes a quarantined copy, and returns only once neither name exists (an
   *  unhide racing it cannot leave a live copy behind). */
  remove(kind: ObjectKind, id: string): Promise<"removed" | "absent">;
  /** Idempotent move out of the live tree. New opens fail at once; a transfer that already holds the
   *  file open may finish (the caller's transfer deadline bounds it). Throws when the file keeps a live
   *  name after the move (a second name for the same file, left by an older version's interrupted unhide). */
  quarantine(kind: ObjectKind, id: string): Promise<"moved" | "absent">;
  /** Idempotent move back into the live tree (an unhide): one atomic rename, so the file always keeps
   *  exactly one name, whatever other hides and unhides run at the same time. Refuses when a different
   *  file is live under this id; never removes a name. "absent" when the file is in neither place. */
  unquarantine(kind: ObjectKind, id: string): Promise<"moved" | "absent">;
  /** Removes stale temp files and files (live or quarantined) older than `olderThanMs` that `isKnown` does not accept. */
  sweep(isKnown: (kind: ObjectKind, id: string) => Promise<boolean>, olderThanMs: number,
    options?: { dryRun?: boolean }): Promise<number>;
}

const DIRECTORY: Record<ObjectKind, string> = { original: "originals", rendition: "renditions" };
const KINDS = Object.keys(DIRECTORY) as ObjectKind[];
const PRIVATE_DIR = 0o700;
const PRIVATE_FILE = 0o600;

function check(kind: ObjectKind, id: string) {
  if (typeof kind !== "string" || !Object.hasOwn(DIRECTORY, kind) || !isUuid(id)) throw new TypeError("Invalid object reference");
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

/** Points a test can pause at, to run another operation in between (never set by the app). */
export type StoreStep = "remove:live" | "remove:quarantine" | "unquarantine:checked" | "unquarantine:moved";
export type StoreOptions = { onStep?: (step: StoreStep, kind: ObjectKind, id: string) => Promise<void> | void };

// A remove stops after a pass that finds neither name. A concurrent unhide can only move a quarantined
// copy back live while that copy exists, and a pass removes it; the bound only guards against a bug.
const MAX_REMOVE_PASSES = 8;

export function createObjectStore(root: string, options: StoreOptions = {}): ObjectStore {
  const step = async (name: StoreStep, kind: ObjectKind, id: string) => { await options.onStep?.(name, kind, id); };
  if (!root.startsWith("/") || root.includes("\0")) throw new TypeError("The media root must be an absolute path");
  const live = (kind: ObjectKind, id: string) => join(/*turbopackIgnore: true*/ root, DIRECTORY[kind], id.slice(0, 2).toLowerCase(), id.toLowerCase());
  const quarantined = (kind: ObjectKind, id: string) => join(/*turbopackIgnore: true*/ root, "quarantine", kind, id.toLowerCase());
  const temp = () => join(/*turbopackIgnore: true*/ root, "tmp", randomUUID());
  const dir = (path: string) => mkdir(path, { recursive: true, mode: PRIVATE_DIR });

  // Refuses unless each folder of a move under the root is a real directory: a symlink put in place
  // of quarantine/<kind> or a live <aa> folder would send a file elsewhere. `create` makes the target
  // folder first; a source folder that does not exist is fine (there is nothing to move).
  async function realDirs(parts: string[], create: boolean) {
    if (create) await dir(join(/*turbopackIgnore: true*/ root, ...parts));
    for (let depth = 1; depth <= parts.length; depth += 1) {
      let info;
      try {
        info = await lstat(join(/*turbopackIgnore: true*/ root, ...parts.slice(0, depth)));
      } catch (error) {
        if (!create && missing(error)) return;
        throw error;
      }
      if (!info.isDirectory()) throw new Error("a media folder is not a real directory");
    }
  }
  const liveFolder = (kind: ObjectKind, id: string) => [DIRECTORY[kind], id.slice(0, 2).toLowerCase()];
  const quarantineFolder = (kind: ObjectKind) => ["quarantine", kind];

  async function openFile(path: string): Promise<FileHandle | null> {
    try {
      // Never follow a link, even though only this process writes here.
      return await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (error) {
      // A link where a file should be is refused as if nothing were there.
      if (missing(error) || (error as NodeJS.ErrnoException).code === "ELOOP") return null;
      throw error;
    }
  }

  // The live file; with the explicit option, a quarantined copy too (a hide may still be moving files).
  async function openReadable(kind: ObjectKind, id: string, options?: ReadOptions) {
    return (await openFile(live(kind, id))) ?? (options?.quarantined === true ? await openFile(quarantined(kind, id)) : null);
  }

  async function fileSize(path: string) {
    try {
      const info = await lstat(path);
      return info.isFile() ? info.size : null;
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    }
  }

  return {
    async put(kind, id, body, { maxBytes, expectedSize, signal }) {
      check(kind, id);
      const target = live(kind, id);
      await dir(join(root, "tmp"));
      await dir(join(/*turbopackIgnore: true*/ target, ".."));
      const path = temp();
      const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, PRIVATE_FILE);
      const reader = body.getReader();
      const hash = createHash("sha256");
      let received = 0;
      const onAbort = () => { void reader.cancel(signal?.reason).catch(() => undefined); };
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        if (signal?.aborted) throw signal.reason ?? new Error("Aborted");
        for (;;) {
          const { value, done } = await reader.read();
          if (signal?.aborted) throw signal.reason ?? new Error("Aborted");
          if (done) break;
          received += value.byteLength;
          if (received > maxBytes) throw new ObjectTooLarge();
          if (expectedSize !== undefined && received > expectedSize) throw new ObjectSizeMismatch();
          hash.update(value);
          let written = 0;
          while (written < value.byteLength) {
            const { bytesWritten } = await file.write(value, written, value.byteLength - written);
            written += bytesWritten;
          }
        }
        if (expectedSize !== undefined && received !== expectedSize) throw new ObjectSizeMismatch();
        await file.sync();
        await file.close();
        try {
          // link() never replaces an existing name, so a second upload of the same id cannot overwrite.
          await link(path, target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new ObjectExists();
          throw error;
        }
        await unlink(path);
        const folder = await open(join(/*turbopackIgnore: true*/ target, ".."), constants.O_RDONLY | constants.O_DIRECTORY);
        try { await folder.sync(); } finally { await folder.close(); }
        return { id: id.toLowerCase(), size: received, etag: `"${hash.digest("hex")}"` };
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        await file.close().catch(() => undefined);
        await unlink(path).catch(() => undefined);
        throw error;
      } finally {
        signal?.removeEventListener("abort", onAbort);
        reader.releaseLock();
      }
    },

    async stat(kind, id, options) {
      check(kind, id);
      const size = await fileSize(live(kind, id)) ?? (options?.quarantined === true ? await fileSize(quarantined(kind, id)) : null);
      return size === null ? null : { size };
    },

    async open(kind, id, expect, range, signal, options) {
      check(kind, id);
      const gone = () => new Response(null, { status: 404 });
      if (signal.aborted) throw signal.reason ?? new Error("Aborted");
      const file = await openReadable(kind, id, options);
      if (!file) return gone();
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size !== expect.size) {
          await file.close();
          return gone();
        }
        const last = info.size - 1;
        if (range && (range.start < 0 || range.end < range.start || range.end > last)) {
          await file.close();
          return new Response(null, { status: 416 });
        }
        if (info.size === 0) {
          await file.close();
          return new Response(new Uint8Array(0), { status: 200, headers: { "content-length": "0" } });
        }
        const start = range?.start ?? 0;
        const end = range?.end ?? last;
        const count = end - start + 1;
        const headers = new Headers({ "content-length": String(count), "accept-ranges": "bytes" });
        if (expect.contentType) headers.set("content-type", expect.contentType);
        if (expect.etag) headers.set("etag", expect.etag);
        if (range) headers.set("content-range", `bytes ${start}-${end}/${info.size}`);
        const stream = file.createReadStream({ start, end, autoClose: true, highWaterMark: 256 * 1024 });
        const close = () => stream.destroy(signal.reason instanceof Error ? signal.reason : new Error("Aborted"));
        signal.addEventListener("abort", close, { once: true });
        stream.once("close", () => signal.removeEventListener("abort", close));
        return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status: range ? 206 : 200, headers });
      } catch (error) {
        await file.close().catch(() => undefined);
        throw error;
      }
    },

    async readAll(kind, id, expect, signal, options) {
      check(kind, id);
      const file = await openReadable(kind, id, options);
      if (!file) return null;
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size !== expect.size) return null;
        const bytes = Buffer.alloc(info.size);
        let read = 0;
        while (read < bytes.length) {
          if (signal.aborted) throw signal.reason ?? new Error("Aborted");
          const { bytesRead } = await file.read(bytes, read, bytes.length - read, read);
          if (bytesRead === 0) return null;
          read += bytesRead;
        }
        if (expect.etag && `"${createHash("sha256").update(bytes).digest("hex")}"` !== expect.etag) return null;
        return bytes;
      } finally {
        await file.close().catch(() => undefined);
      }
    },

    async remove(kind, id) {
      check(kind, id);
      // A move between the two names (an unhide renames quarantine -> live, a hide renames
      // live -> quarantine) can slip between the two unlinks of one pass and leave that pass empty.
      // Passes alternate their order, so the pass after such a miss looks at the destination first,
      // and only two empty passes in a row (one in each order) end the loop.
      let removed = false;
      let empty = 0;
      for (let pass = 0; pass < MAX_REMOVE_PASSES; pass += 1) {
        let found = false;
        const liveName = [live(kind, id), "remove:live"] as const;
        const quarantineName = [quarantined(kind, id), "remove:quarantine"] as const;
        for (const [path, name] of pass % 2 === 0 ? [liveName, quarantineName] : [quarantineName, liveName]) {
          try {
            await unlink(path);
            found = true;
          } catch (error) {
            if (!missing(error)) throw error;
          }
          await step(name, kind, id);
        }
        if (found) {
          removed = true;
          empty = 0;
        } else if ((empty += 1) >= 2) {
          return removed ? "removed" : "absent";
        }
      }
      throw new Error("the object kept reappearing while it was removed");
    },

    async quarantine(kind, id) {
      check(kind, id);
      await realDirs(quarantineFolder(kind), true);
      await realDirs(liveFolder(kind, id), false);
      try {
        await rename(live(kind, id), quarantined(kind, id));
      } catch (error) {
        if (!missing(error)) throw error;
        // A repeat of an earlier, finished move is still a success.
        return await fileSize(quarantined(kind, id)) !== null ? "moved" : "absent";
      }
      // rename() between two names of the same file does nothing and reports success: the file would
      // still be live. A file a concurrent unhide moved back has one name and is that unhide's to report.
      const left = await lstat(live(kind, id)).catch((error: unknown) => { if (missing(error)) return null; throw error; });
      if (left && left.nlink > 1) throw new Error("the object still has a live name after the move");
      return "moved";
    },

    async unquarantine(kind, id) {
      check(kind, id);
      const target = live(kind, id);
      const source = quarantined(kind, id);
      await realDirs(liveFolder(kind, id), true);
      await realDirs(quarantineFolder(kind), false);
      const info = (path: string) => lstat(path).catch((error: unknown) => { if (missing(error)) return null; throw error; });
      // Nothing in quarantine: a repeat of an earlier, finished move (or one a concurrent unhide made) is still a success.
      const settled = async () => await fileSize(target) !== null ? "moved" as const : "absent" as const;
      const found = await info(source);
      if (!found) return await settled();
      // Only a regular file ever goes live: never a symlink or anything else found in quarantine.
      if (!found.isFile()) throw new Error("quarantined object is not a regular file");
      const current = await info(target);
      if (current) {
        // A different live file under this id is never replaced, and the quarantined copy is kept for a person.
        if (!current.isFile() || current.ino !== found.ino || current.dev !== found.dev) throw new Error("a different object is already live under this id");
        // Both names are the same file (an older version's unhide stopped between link and unlink): it is
        // live already. Removing the quarantined name could race a hide and drop the file's last name.
        return "moved";
      }
      await step("unquarantine:checked", kind, id);
      // One atomic rename: the file has exactly one name before and after, whoever else moves it.
      try {
        await rename(source, target);
      } catch (error) {
        if (!missing(error)) throw error;
        return await settled();
      }
      await step("unquarantine:moved", kind, id);
      const folder = await open(join(/*turbopackIgnore: true*/ target, ".."), constants.O_RDONLY | constants.O_DIRECTORY);
      try { await folder.sync(); } finally { await folder.close(); }
      return "moved";
    },

    async sweep(isKnown, olderThanMs, options) {
      const dryRun = options?.dryRun === true;
      const cutoff = Date.now() - olderThanMs;
      let removed = 0;
      const stale = async (path: string) => {
        try {
          const info = await lstat(path);
          return info.isFile() && info.mtimeMs <= cutoff;
        } catch (error) {
          if (missing(error)) return false;
          throw error;
        }
      };
      const list = async (path: string) => {
        try { return await readdir(path); } catch (error) { if (missing(error)) return []; throw error; }
      };
      for (const name of await list(join(root, "tmp"))) {
        const path = join(root, "tmp", name);
        if (await stale(path)) { if (!dryRun) await unlink(path).catch(() => undefined); removed += 1; }
      }
      for (const kind of KINDS) {
        for (const prefix of await list(join(/*turbopackIgnore: true*/ root, DIRECTORY[kind]))) {
          for (const name of await list(join(/*turbopackIgnore: true*/ root, DIRECTORY[kind], prefix))) {
            const path = join(/*turbopackIgnore: true*/ root, DIRECTORY[kind], prefix, name);
            // Only a well-formed name in its own folder can be an object; anything else is left for a person to look at.
            if (!isUuid(name) || name.slice(0, 2).toLowerCase() !== prefix || !await stale(path)) continue;
            if (await isKnown(kind, name)) continue;
            if (!dryRun) await unlink(path).catch(() => undefined);
            removed += 1;
          }
        }
        // Quarantine too: a hidden item's files keep their registered id, so only a copy whose item
        // was deleted (a delete that raced an unhide, or one that stopped half way) is unknown here.
        for (const name of await list(join(/*turbopackIgnore: true*/ root, "quarantine", kind))) {
          const path = join(/*turbopackIgnore: true*/ root, "quarantine", kind, name);
          if (!isUuid(name) || name !== name.toLowerCase() || !await stale(path)) continue;
          if (await isKnown(kind, name)) continue;
          if (!dryRun) await unlink(path).catch(() => undefined);
          removed += 1;
        }
      }
      return removed;
    },
  };
}

/** Where a live object's file sits under `root`, for an operator tool that hands the path to a local
 *  reviewer. Only an app-generated kind and UUID are ever joined into it. */
export function liveObjectPath(root: string, kind: ObjectKind, id: string) {
  if (!root.startsWith("/") || root.includes("\0")) throw new TypeError("The media root must be an absolute path");
  check(kind, id);
  return join(/*turbopackIgnore: true*/ root, DIRECTORY[kind], id.slice(0, 2).toLowerCase(), id.toLowerCase());
}

/** Throws unless the media root is a directory only the service account can enter. */
export async function assertPrivateRoot(root: string) {
  const info = await stat(root);
  if (!info.isDirectory()) throw new Error("The media root is not a directory");
  if ((info.mode & 0o077) !== 0) throw new Error("The media root must not be accessible to other accounts (mode 0700)");
  if (typeof process.getuid === "function" && info.uid !== process.getuid()) throw new Error("The media root must belong to the service account");
}
