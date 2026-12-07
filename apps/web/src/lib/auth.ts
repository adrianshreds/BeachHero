import { currentAccount } from "@/lib/better-auth/viewer";
import { createClient } from "@/lib/db/server";

export async function getViewer() {
  const [supabase, user] = await Promise.all([createClient(), currentAccount()]);
  let isModerator = false;
  if (user) {
    const { data } = await supabase.rpc<boolean>("is_moderator");
    isModerator = data === true;
  }
  return { supabase, user, isModerator };
}
