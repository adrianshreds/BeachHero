// Pure, so unit tests import it directly. data.ts re-exports both.
import { isUuid } from "../media/rules.ts";
import { parseUsername } from "./rules.ts";

export function avatarPath(username: string, version: string) {
  return `/api/profile/avatar/${username}?v=${version}`;
}

/**
 * The signed-in viewer's own photo for the header's Account button, through the same public avatar path everyone
 * else uses, so a hidden profile or a removed photo shows the person icon. Null for no photo, a hidden profile or
 * anything malformed.
 */
export function ownAvatarPath(profile: { username: string | null; avatar_version: string | null; hidden: boolean } | null | undefined) {
  if (!profile?.username || !profile.avatar_version || profile.hidden) return null;
  if (parseUsername(profile.username).username !== profile.username || !isUuid(profile.avatar_version)) return null;
  return avatarPath(profile.username, profile.avatar_version);
}
