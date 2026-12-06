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
    const username = parseUsername(fields.username);
    if (username.error) return failed(username.error, 422);
    const bio = validateBio(fields.bio);
    if (bio.error) return failed(bio.error, 422);

    // Instagram is changed only when the request carries it, so an older form can
    // neither erase nor publish a saved handle.
    const changesInstagram = Object.hasOwn(fields, "instagram");
    const instagram = parseInstagramHandle(fields.instagram);
    if (changesInstagram && instagram.error) return failed(instagram.error, 422);
    const handle = instagram.handle ?? null;

    const { data, error } = await (await createClient()).rpc("save_public_profile", {
      p_username: username.username, p_bio: bio.bio,
      p_instagram: changesInstagram ? handle : null, p_change_instagram: changesInstagram,
    });
    if (!error && data === "inactive") return new Response(null, { headers, status: 401 });
    if (!error && data === "taken") return failed("profileUsernameTaken", 409);
    if (!error && data === "reserved") return failed("profileUsernameReserved", 422);
    if (!error && data === "inappropriate") return failed("profileUsernameInappropriate", 422);
    if (!error && data === "invalid") return failed("profileUsernameInvalid", 422);
    if (!error && data === "instagram_invalid") return failed("profileInstagramInvalid", 422);
    if (!error && data === "bio_invalid") return failed("profileBioInvalid", 422);
    if (error || data !== "saved") return failed("profileSaveFailed", 503);
    return Response.json({
      username: username.username, bio: bio.bio,
      ...changesInstagram ? { instagram: handle } : {},
    }, { headers });
  } catch {
    return failed("profileSaveFailed", 503);
  }
}
