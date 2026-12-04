// Preloaded only in the app process launched by --checks. The browser test
// controls this fault through the launcher's private directory.
import { appendFile, readFile } from "node:fs/promises";
import { decodeJwt } from "jose";

const fixture = new URL(import.meta.url).searchParams.get("fixture");
if (!fixture) throw new Error("The Shaka test preload needs a private fixture path");

const origin = process.env.NEXT_PUBLIC_SUPABASE_URL;
const readRpc = `${origin}/rest/v1/rpc/capture_shakas`;
const writeRpc = `${origin}/rest/v1/rpc/set_capture_shaka`;
// HERO-5's map highlight is a public read, selected by beach rather than actor.
const highlightRpc = `${origin}/rest/v1/rpc/beach_shaka_highlight`;
const fetchUpstream = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url === highlightRpc && init?.method === "POST" && typeof init.body === "string") {
    const selected = JSON.parse(await readFile(fixture, "utf8"))?.highlightBeach;
    if (selected && JSON.parse(init.body).p_beach_id === selected) {
      await appendFile(`${fixture}.log`, "highlight\n", { mode: 0o600 });
      return Response.json({ message: "Synthetic Shaka highlight failure" }, { status: 503 });
    }
  }
  if ((url !== readRpc && url !== writeRpc) || init?.method !== "POST" || typeof init.body !== "string") {
    return fetchUpstream(input, init);
  }

  const scope = JSON.parse(await readFile(fixture, "utf8"));
  if (scope && JSON.parse(init.body).p_media_id === scope.mediaId) {
    const bearer = new Headers(init.headers).get("authorization");
    // Claims select a simulated error only. The real API still authorizes
    // every forwarded request.
    let actor;
    try {
      actor = bearer?.startsWith("Bearer ") ? decodeJwt(bearer.slice(7)) : null;
    } catch {
      // A publishable key is not a signed-in actor token.
    }
    if (actor?.role === "authenticated" && actor.sub === scope.accountId) {
      const operation = url === readRpc ? "read" : "write";
      await appendFile(`${fixture}.log`, `${operation}\n`, { mode: 0o600 });
      if (operation === "read" && scope.failReads) {
        return Response.json({ message: "Synthetic Shaka read failure" }, { status: 503 });
      }
    }
  }
  return fetchUpstream(input, init);
};
