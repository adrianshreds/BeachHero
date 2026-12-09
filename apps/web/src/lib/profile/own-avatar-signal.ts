// After a successful photo, visibility or username write, the server answers with the viewer's current own-photo
// address (read after the write, so it carries the current username and visibility) and an opaque tag for that
// viewer. Settings passes both to the header's Account button in the same document, so nothing is refetched and a
// failed background read can never replace Settings and lose what was typed. The button takes an update only for
// the viewer its server render named, and only until the next server render, which always wins.
export const OWN_AVATAR_HEADER = "BeachHero-Own-Avatar";
export const VIEWER_HEADER = "BeachHero-Viewer";
/** The header value for "no photo to show" (none, hidden or removed). */
export const NO_AVATAR = "none";

export type OwnAvatarUpdate = { viewer: string; avatar: string | null };
type Listener = (update: OwnAvatarUpdate) => void;
const listeners = new Set<Listener>();

/** Reads the update from a successful write response; one without both headers (the read-back failed) says nothing. */
export function ownAvatarUpdate(headers: Pick<Headers, "get">): OwnAvatarUpdate | null {
  const viewer = headers.get(VIEWER_HEADER);
  const avatar = headers.get(OWN_AVATAR_HEADER);
  if (!viewer || !avatar) return null;
  if (avatar === NO_AVATAR) return { viewer, avatar: null };
  return /^\/api\/profile\/avatar\/[^/?#]+\?v=[0-9a-f-]{36}$/i.test(avatar) ? { viewer, avatar } : null;
}

export function announceOwnAvatar(response: Response) {
  const update = ownAvatarUpdate(response.headers);
  if (update) for (const listener of listeners) listener(update);
}

export function onOwnAvatar(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
