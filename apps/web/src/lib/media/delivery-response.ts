import type { Delivery } from "../supabase/media-delivery";

const NO_STORE = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" };

/** The same answer for hidden, deleting and unknown ids, for every viewer. */
export const mediaNotFound = (body: string | null = "Not found") => new Response(body, { status: 404, headers: NO_STORE });

/** Answers for every state that is not `ready`. */
export function unreadyResponse(delivery: Exclude<Delivery, { state: "ready" }>, bodies = true): Response {
  const text = (value: string) => (bodies ? value : null);
  if (delivery.state === "missing") return mediaNotFound(text("Not found"));
  if (delivery.state === "preparing") {
    return new Response(text("This capture is preparing its public copy"), {
      status: 503, headers: { ...NO_STORE, "Retry-After": "30", "X-Media-State": "preparing" },
    });
  }
  return new Response(text("Media temporarily unavailable"), { status: 503, headers: { ...NO_STORE, "Retry-After": "2" } });
}
