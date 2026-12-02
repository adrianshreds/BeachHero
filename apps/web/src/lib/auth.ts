import { createClient } from "@/lib/supabase/server";

export async function getViewer() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  let isModerator = false;
  if (user) {
    const { data } = await supabase.from("profiles").select("is_moderator").eq("id", user.id).maybeSingle();
    isModerator = Boolean(data?.is_moderator);
  }
  return { supabase, user, isModerator };
}
