import { currentAccount } from "@/lib/better-auth/viewer";
import { createClient } from "@/lib/db/server";
import { viewerAvatarPath } from "@/lib/profile/data";

/** The request's viewer. `avatar: true` also reads the viewer's own profile photo path (the header uses it). */
export async function getViewer(options: { avatar?: boolean } = {}) {
  const [db, user] = await Promise.all([createClient(), currentAccount()]);
  let isModerator = false;
  let avatar: string | null = null;
  if (user) {
    const [moderator, photo] = await Promise.all([
      db.rpc<boolean>("is_moderator"),
      options.avatar ? viewerAvatarPath(db) : null,
    ]);
    isModerator = moderator.data === true;
    avatar = photo;
  }
  return { db, user, isModerator, avatar };
}
