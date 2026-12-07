import { currentAccount } from "@/lib/better-auth/viewer";
import { createClient } from "@/lib/db/server";

export async function getViewer() {
  const [db, user] = await Promise.all([createClient(), currentAccount()]);
  let isModerator = false;
  if (user) {
    const { data } = await db.rpc<boolean>("is_moderator");
    isModerator = data === true;
  }
  return { db, user, isModerator };
}
