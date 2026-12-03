const READER_ROLE = "beachhero_media_reader";
const RENEW_BEFORE_MS = 30_000;
const RETRY_AFTER_FAILURE_MS = 5_000;

type VerifiedSession = {
  token: string;
  claims: { role?: unknown; exp?: unknown };
};

export function createMediaReaderSession<Reader>({
  issueVerifiedSession,
  bindReader,
  now = Date.now,
}: {
  issueVerifiedSession: () => Promise<VerifiedSession | null>;
  bindReader: (accessToken: () => Promise<string>) => Reader;
  now?: () => number;
}) {
  let cached: { reader: Reader; expiresAt: number } | undefined;
  let pending: Promise<Reader | null> | undefined;
  let generation = 0;
  let retryAt = 0;

  async function renew(current: number): Promise<Reader | null> {
    const session = await issueVerifiedSession();
    if (!session?.token || session.claims.role !== READER_ROLE) return null;
    const { token, claims: { exp } } = session;
    if (typeof exp !== "number" || !Number.isSafeInteger(exp)) return null;
    const expiresAt = exp * 1000;
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= now()) return null;

    const reader = bindReader(async () => {
      if (current !== generation || expiresAt <= now()) {
        throw new Error("Media reader token is no longer active");
      }
      return token;
    });
    cached = { reader, expiresAt };
    return reader;
  }

  return async function getReader(): Promise<Reader | null> {
    if (cached && cached.expiresAt - RENEW_BEFORE_MS > now()) return cached.reader;
    if (pending) return pending;
    if (retryAt > now()) return null;

    // Invalidate the previous reader before attempting renewal. Its token may
    // still be unexpired, but callers must wait for a newly verified session.
    cached = undefined;
    pending = renew(++generation).catch(() => null).then((reader) => {
      if (!reader) retryAt = now() + RETRY_AFTER_FAILURE_MS;
      return reader;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}
