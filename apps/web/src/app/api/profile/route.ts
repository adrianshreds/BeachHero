import { parseInstagramHandle } from "@/lib/profile/instagram";
import { parseUsername, validateBio } from "@/lib/profile/rules";
import { readProfileBody } from "@/lib/profile/body";
import { authorizedProfileSubject, profileResponseHeaders as headers } from "@/lib/profile/request";
import { createClient } from "@/lib/supabase/server";

const MAX_PROFILE_BYTES = 8_192;

function failed(error: string, status: number) {
  return Response.json({ error }, { headers, status });
}

function parseFields(bytes: Buffer) {
  try {
    return JSON.parse(bytes.toString("utf8")) as unknown;
  } catch {
    return null;
  }
}

export async function PATCH(request: Request) {
  const subject = await authorizedProfileSubject(request);
  if (subject instanceof Response) return subject;
  if (!request.body || request.headers.get("content-type") !== "application/json") {
    return failed("profileSaveFailed", 400);
  }

  try {
    const input = await readProfileBody(request.body, MAX_PROFILE_BYTES);
    if (input.error) return failed("profileSaveFailed", 400);
    const form: unknown = parseFields(input.bytes);
    if (!form || typeof form !== "object") return failed("profileSaveFailed", 400);
    const fields = form as Record<string, unknown>;
    // Each detail is changed only when the request carries it, so a form that is out of
    // date (another tab removed the handle or renamed the profile) cannot write back
    // values its owner did not touch. An older form sends username and bio and nothing
    // else: that still saves both and neither erases nor publishes a saved handle.
    const changesUsername = Object.hasOwn(fields, "username");
    const changesBio = Object.hasOwn(fields, "bio");
    const changesInstagram = Object.hasOwn(fields, "instagram");
    if (!changesUsername && !changesBio && !changesInstagram) return failed("profileSaveFailed", 400);
    const username = changesUsername ? parseUsername(fields.username) : { username: null, error: undefined };
    if (username.error) return failed(username.error, 422);
    const bio = changesBio ? validateBio(fields.bio) : { bio: null, error: undefined };
    if (bio.error) return failed(bio.error, 422);
    const instagram = parseInstagramHandle(fields.instagram);
    if (changesInstagram && instagram.error) return failed(instagram.error, 422);
    const handle = instagram.handle ?? null;

    const supabase = await createClient();
    const { data, error } = await supabase.rpc("save_public_profile", {
      p_username: username.username, p_bio: bio.bio,
      p_instagram: changesInstagram ? handle : null, p_change_instagram: changesInstagram,
      p_change_username: changesUsername, p_change_bio: changesBio,
    });
    if (!error && data === "inactive") return new Response(null, { headers, status: 401 });
    if (!error && data === "taken") return failed("profileUsernameTaken", 409);
    if (!error && data === "reserved") return failed("profileUsernameReserved", 422);
    if (!error && data === "inappropriate") return failed("profileUsernameInappropriate", 422);
    if (!error && data === "invalid") return failed("profileUsernameInvalid", 422);
    if (!error && data === "instagram_invalid") return failed("profileInstagramInvalid", 422);
    if (!error && data === "bio_invalid") return failed("profileBioInvalid", 422);
    if (error || data !== "saved") return failed("profileSaveFailed", 503);
    // The saved state, so a form that was out of date shows what is really public now.
    // If the write succeeded but reading it back did not, say so and report only the
    // details this request wrote: a missing detail must never read as a removed one.
    const { data: current, error: readError } = await supabase.rpc("own_public_profile").single();
    const saved = current as { username: string | null; bio: string | null; instagram: string | null } | null;
    if (readError || !saved) {
      return Response.json({
        verified: false,
        ...changesUsername ? { username: username.username } : {},
        ...changesBio ? { bio: bio.bio } : {},
        ...changesInstagram ? { instagram: handle } : {},
      }, { headers });
    }
    return Response.json({ username: saved.username, bio: saved.bio, instagram: saved.instagram }, { headers });
  } catch {
    return failed("profileSaveFailed", 503);
  }
}
