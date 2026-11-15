import type { OwnerMediaStatusResult } from "@/lib/media/owner-media-status";

/**
 * HERO-45 explicit "Check status" for unresolved uploads — OBSERVATIONAL ONLY.
 *
 * Runs one owner-scoped read per explicit user click for a retained media UUID
 * and remembers what that read saw. It never finalizes, publishes, withdraws,
 * re-uploads, retries, polls, persists, or changes any upload/consent/retry
 * state: callers keep every unresolved entry exactly as it was. A result is a
 * dated, possibly stale observation of separate non-atomic reads, never a
 * verdict ("completed", "private", "published").
 */

export type StatusCheckFn = (mediaId: string) => Promise<OwnerMediaStatusResult>;

export type StatusObservation =
  | { kind: "result"; result: OwnerMediaStatusResult; receivedAt: number }
  /** The request rejected (network, server, chunk load). Nothing is known. */
  | { kind: "transport"; receivedAt: number }
  /** A reply named a different media id than requested; discarded as untrustworthy. */
  | { kind: "mismatch"; receivedAt: number };

export type StatusCheckEntry = {
  checking: boolean;
  /** Last settled observation for this id (kept, marked older, while a new check runs). */
  last?: StatusObservation;
};

export type StatusCheckSnapshot = Readonly<Record<string, StatusCheckEntry>>;

export type UploadStatusChecker = {
  subscribe(listener: () => void): () => void;
  getSnapshot(): StatusCheckSnapshot;
  /** `busy` when a check for the same id is already in flight (duplicate refused). */
  request(mediaId: string): "started" | "busy";
  /** Drop any observation and in-flight reply for an id (e.g. a retry started). */
  invalidate(mediaId: string): void;
};

export function createUploadStatusChecker(
  check: StatusCheckFn,
  now: () => number = () => Date.now(),
): UploadStatusChecker {
  let snapshot: StatusCheckSnapshot = {};
  const tokens = new Map<string, number>();
  const listeners = new Set<() => void>();
  let seq = 0;

  const write = (mediaId: string, entry: StatusCheckEntry | undefined) => {
    const next = { ...snapshot };
    if (entry) next[mediaId] = entry;
    else delete next[mediaId];
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };

  const settle = (mediaId: string, token: number, observation: StatusObservation) => {
    // Identity guard: only the latest request for this id may write, so a late
    // reply for an earlier request (or for an invalidated id) is ignored.
    if (tokens.get(mediaId) !== token) return;
    tokens.delete(mediaId);
    write(mediaId, { checking: false, last: observation });
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    request(mediaId) {
      if (snapshot[mediaId]?.checking) return "busy";
      const token = ++seq;
      tokens.set(mediaId, token);
      write(mediaId, { checking: true, last: snapshot[mediaId]?.last });
      let pending: Promise<OwnerMediaStatusResult>;
      try {
        pending = Promise.resolve(check(mediaId));
      } catch (error) {
        pending = Promise.reject(error);
      }
      pending.then(
        (result) => {
          const sameId =
            result && typeof result === "object" && typeof result.kind === "string" &&
            (result.kind !== "confirmed" || result.mediaId === mediaId);
          settle(
            mediaId,
            token,
            sameId ? { kind: "result", result, receivedAt: now() } : { kind: "mismatch", receivedAt: now() },
          );
        },
        () => settle(mediaId, token, { kind: "transport", receivedAt: now() }),
      );
      return "started";
    },
    invalidate(mediaId) {
      tokens.delete(mediaId);
      if (snapshot[mediaId]) write(mediaId, undefined);
    },
  };
}

const UPLOAD_WORDS: Record<string, string> = {
  uploading: "still marked as uploading (not finalized when read)",
  processing: "marked as processing",
  ready: "marked as ready",
  removed: "marked as removed",
};

const PUBLIC_WORDS: Record<string, string> = {
  public: "was publicly visible when read",
  not_public: "was not publicly visible when read (this does not mean it is private)",
  unknown: "could not be determined",
};

const RECEIPT_WORDS: Record<string, string> = {
  live: "a publication request is recorded",
  withdrawn: "a publication was withdrawn",
  blocked: "republication is blocked after a removal",
  none: "no publication request was found",
  unknown: "the publication record could not be read",
};

/**
 * Plain-language lines for one observation. Upload and public-gallery lines
 * are kept separate because they come from separate reads that may disagree.
 * Never says completed, private or published as a conclusion.
 */
export function describeStatusObservation(observation: StatusObservation): string[] {
  if (observation.kind === "transport") {
    return ["Status check did not complete (connection or server problem). Nothing is known and nothing was changed."];
  }
  if (observation.kind === "mismatch") {
    return ["Status check returned an answer for a different file, so it was ignored. Nothing was changed."];
  }
  const result = observation.result;
  switch (result.kind) {
    case "confirmed":
      return [
        `Upload record: ${UPLOAD_WORDS[result.upload] ?? "in an unrecognized state"}.`,
        `Public gallery check (separate read): ${PUBLIC_WORDS[result.publication.state] ?? PUBLIC_WORDS.unknown}; ${RECEIPT_WORDS[result.publication.receipt] ?? RECEIPT_WORDS.unknown}.`,
        "These reads happened at different moments, may disagree, and may already be out of date.",
      ];
    case "denied":
      return ["Status check was refused: you may be signed out. This does not mean the file is private or missing."];
    case "not_found":
      return ["No upload with this media id was found for your account when read. This does not mean it is private; keep this entry."];
    case "invalid_id":
      return ["This media id could not be checked."];
    case "unknown":
    default:
      return ["Status could not be determined (server or connection problem). Nothing is known and nothing was changed."];
  }
}

export function formatObservedTime(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return new Date(ms).toISOString();
  }
}
