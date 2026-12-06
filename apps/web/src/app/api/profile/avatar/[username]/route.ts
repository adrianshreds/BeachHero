import { isUuid } from "@/lib/media/rules";
import { parseUsername } from "@/lib/profile/rules";
import { createClient } from "@/lib/supabase/server";

const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

type Context = { params: Promise<{ username: string }> };

export async function GET(request: Request, { params }: Context) {
  const { username } = await params;
  const version = new URL(request.url).searchParams.get("v");
  if (parseUsername(username).username !== username || !isUuid(version)) {
    return new Response(null, { headers, status: 404 });
  }
  const { data, error } = await (await createClient()).rpc("public_profile_avatar", {
    p_username: username, p_version: version,
  });
  if (error) return new Response(null, { headers, status: 503 });
  if (typeof data !== "string") return new Response(null, { headers, status: 404 });
  return new Response(new Uint8Array(Buffer.from(data, "base64")), {
    headers: { ...headers, "Content-Type": "image/webp" },
  });
}
