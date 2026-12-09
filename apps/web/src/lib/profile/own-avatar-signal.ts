// After a successful photo, visibility or username write, the server answers with the viewer's current own-photo
// address (read after the write, so it carries the current username and visibility) and an opaque tag for that
// viewer. Settings passes both to the header's Account button in the same document, so nothing is refetched and a
// failed background read can never replace Settings and lose what was typed.
//
// Ordering: every write takes a ticket when it starts, naming the viewer and the server render the Account button
// showed at that moment, plus a number that grows with each write in this document. The button takes a response
// only for its own viewer, only while that same render is still current, and only if no later-started write has
// already answered. A newer server render always wins over a response that was still in flight when it arrived.
export const OWN_AVATAR_HEADER = "BeachHero-Own-Avatar";
export const VIEWER_HEADER = "BeachHero-Viewer";
/** The header value for "no photo to show" (none, hidden or removed). */
export const NO_AVATAR = "none";

export type OwnAvatarUpdate = { viewer: string; avatar: string | null };
/** What the page showed when a write started: the render's viewer tag and snapshot, and the write's start order. */
export type OwnAvatarWrite = { viewer: string | null; snapshot: string; order: number };
export type OwnAvatarAnswer = OwnAvatarUpdate & { write: OwnAvatarWrite };
type Listener = (answer: OwnAvatarAnswer) => void;
const listeners = new Set<Listener>();
let rendered: { viewer: string | null; snapshot: string } = { viewer: null, snapshot: "" };
let started = 0;

/** Reads the update from a successful write response; one without both headers (the read-back failed) says nothing. */
export function ownAvatarUpdate(headers: Pick<Headers, "get">): OwnAvatarUpdate | null {
  const viewer = headers.get(VIEWER_HEADER);
  const avatar = headers.get(OWN_AVATAR_HEADER);
  if (!viewer || !avatar) return null;
  if (avatar === NO_AVATAR) return { viewer, avatar: null };
  return /^\/api\/profile\/avatar\/[^/?#]+\?v=[0-9a-f-]{36}$/i.test(avatar) ? { viewer, avatar } : null;
}

/** The Account button records the server render it is showing; an empty snapshot means none. */
export function showingRender(viewer: string | null, snapshot: string) {
  rendered = { viewer, snapshot };
}

/** Call before sending a write; pass the ticket to `announceOwnAvatar` with its response. */
export function startOwnAvatarWrite(): OwnAvatarWrite {
  return { ...rendered, order: ++started };
}

export function announceOwnAvatar(response: Response, write: OwnAvatarWrite) {
  const update = ownAvatarUpdate(response.headers);
  if (update) for (const listener of listeners) listener({ ...update, write });
}

export function onOwnAvatar(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Whether the button showing `current` (a server render and the update it took last, if any) takes `answer`: same
 * viewer as the render and as the write's start, the write started under this very render, and it started after
 * any write whose answer was already taken.
 */
export function takesAnswer(
  current: { viewer: string | null; snapshot: string; taken: number },
  answer: OwnAvatarAnswer,
) {
  return Boolean(current.viewer && current.snapshot)
    && answer.viewer === current.viewer
    && answer.write.viewer === current.viewer
    && answer.write.snapshot === current.snapshot
    && answer.write.order > current.taken;
}
