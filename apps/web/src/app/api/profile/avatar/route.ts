import { betterAuthRuntime } from "@/lib/better-auth/config";
import { PhotoResolutionError } from "@/lib/media/photo-input";
import { isUuid } from "@/lib/media/rules";
import { renderAvatar } from "@/lib/profile/avatar";
import { ownAvatarHeaders, readOwnAvatar } from "@/lib/profile/own-avatar-headers";
import { isAvatarType, MAX_AVATAR_INPUT_BYTES, type AvatarError } from "@/lib/profile/rules";

import { readProfileBody } from "@/lib/profile/body";
import { authorizedProfileSubject, profileResponseHeaders as headers } from "@/lib/profile/request";

let activeUploads = 0;

function failed(error: AvatarError, status: number) {
  return Response.json({ error }, { headers, status });
}

async function writeAvatar(subject: string, webp: Buffer | null) {
  const { rows: [{ result }] } = await betterAuthRuntime().pool.query<{ result: string }>(
    "select beachhero_private.write_profile_avatar($1, $2) as result", [subject, webp],
  );
  if (result === "inactive") return new Response(null, { headers, status: 401 });
  if (result === "username_required") return failed("profileAvatarNeedsUsername", 409);
  // A successful write also names the viewer's current photo address for this tab's Account button: none after a
  // removal, else read back, so the current username and visibility count (another tab may have changed them).
  if (result === "removed") return new Response(null, { headers: { ...headers, ...await ownAvatarHeaders(null) }, status: 204 });
  if (isUuid(result)) return Response.json({ version: result }, { headers: { ...headers, ...await ownAvatarHeaders(await readOwnAvatar()) } });
  return failed("profileAvatarFailed", 503);
}

export async function PUT(request: Request) {
  const subject = await authorizedProfileSubject(request);
  if (subject instanceof Response) return subject;

  const contentType = request.headers.get("content-type");
  if (!isAvatarType(contentType)) return failed("profileAvatarType", 415);
  if (Number(request.headers.get("content-length")) > MAX_AVATAR_INPUT_BYTES) return failed("profileAvatarLarge", 413);
  if (!request.body) return failed("profileAvatarUnreadable", 422);
  if (activeUploads >= 2) return failed("profileAvatarFailed", 503);

  activeUploads++;
  try {
    const input = await readProfileBody(request.body, MAX_AVATAR_INPUT_BYTES);
    if (input.error === "too_large") return failed("profileAvatarLarge", 413);
    if (input.error === "timeout") return failed("profileAvatarFailed", 503);
    if (input.error) return failed("profileAvatarUnreadable", 422);
    let image: Buffer;
    try {
      image = await renderAvatar(input.bytes, contentType);
    } catch (error) {
      return failed(error instanceof PhotoResolutionError ? "profileAvatarResolution" : "profileAvatarUnreadable", 422);
    }
    return await writeAvatar(subject, image);
  } catch {
    return failed("profileAvatarFailed", 503);
  } finally {
    activeUploads--;
  }
}

export async function DELETE(request: Request) {
  const subject = await authorizedProfileSubject(request);
  if (subject instanceof Response) return subject;
  return writeAvatar(subject, null).catch(() => failed("profileAvatarFailed", 503));
}
