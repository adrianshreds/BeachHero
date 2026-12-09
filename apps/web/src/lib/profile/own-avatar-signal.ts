// Settings tells the header's Account button that a change it saved moved the viewer's own photo address (a new,
// replaced or removed photo, hiding or showing the profile, a new username). Nothing is refetched for it, so a
// failed background read can never replace Settings and lose what was typed. Lives only in this document: a full
// load (sign-out is one) starts empty, and the button lets any newer address from the server win.
type Listener = (path: string | null) => void;
const listeners = new Set<Listener>();

export function announceOwnAvatar(path: string | null) {
  for (const listener of listeners) listener(path);
}

export function onOwnAvatar(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
