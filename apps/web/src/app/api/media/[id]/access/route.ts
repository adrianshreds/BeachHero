import { NextResponse } from "next/server";
import { mediaContentUrl } from "@/lib/media/delivery";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * Legacy access endpoint — never returns Storage signed URLs.
 * Points clients at the per-request content proxy instead.
 */
export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: "Invalid media id" }, { status: 400 });
  }

  return NextResponse.json(
    {
      delivery: "proxy",
      path: mediaContentUrl(id),
      note: "Media bytes are served via per-request authorization checks. Storage signed URLs are not issued to clients.",
    },
    {
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
      },
    },
  );
}
