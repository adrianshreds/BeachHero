import { NextResponse } from "next/server";
import { mintAuthorizedMediaUrl } from "@/lib/media/signed-url";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: "Invalid media id" }, { status: 400 });
  }

  const result = await mintAuthorizedMediaUrl(id);
  if (!result.ok) {
    const status =
      result.message === "Sign in required."
        ? 401
        : result.message.includes("removed")
          ? 410
          : 404;
    return NextResponse.json({ error: result.message }, { status });
  }

  return NextResponse.json(
    {
      url: result.url,
      expiresIn: result.expiresIn,
      mediaType: result.mediaType,
    },
    {
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
      },
    },
  );
}
