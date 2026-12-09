import { authorizedProfileSubject, profileResponseHeaders as headers } from "@/lib/profile/request";
import { createClient } from "@/lib/db/server";
import { ownAvatarHeaders, readOwnAvatar } from "@/lib/profile/own-avatar-headers";

async function updateVisibility(request: Request, hidden: boolean) {
  const subject = await authorizedProfileSubject(request);
  if (subject instanceof Response) return subject;

  try {
    const { data, error } = await (await createClient()).rpc("set_public_profile_hidden", { p_hidden: hidden });
    // Hidden shows no photo; public again reads the current address back for this tab's Account button.
    if (!error && data === "saved") {
      const avatar = await ownAvatarHeaders(hidden ? null : await readOwnAvatar());
      return new Response(null, { headers: { ...headers, ...avatar }, status: 204 });
    }
    if (!error && data === "inactive") return new Response(null, { headers, status: 401 });
    if (!error && data === "username_required") return new Response(null, { headers, status: 409 });
  } catch {
    // Report the same localized failure for RPC and connection errors.
  }
  return new Response(null, { headers, status: 503 });
}

export async function DELETE(request: Request) {
  return updateVisibility(request, true);
}

export async function PUT(request: Request) {
  return updateVisibility(request, false);
}
