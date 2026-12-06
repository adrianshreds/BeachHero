// Preloaded only in the app process launched by --checks. The browser test
// controls this fault through the launcher's private directory.
import { appendFile, readFile } from "node:fs/promises";
import { decodeJwt } from "jose";

const fixture = new URL(import.meta.url).searchParams.get("fixture");
if (!fixture) throw new Error("The Shaka test preload needs a private fixture path");

const origin = process.env.NEXT_PUBLIC_SUPABASE_URL;
const weeklyRpc = `${origin}/rest/v1/rpc/landing_weekly_clips`;
const deliveryRpc = `${origin}/rest/v1/rpc/media_delivery_target`;
const mediaStorage = "/storage/v1/object/authenticated/media/";
const readRpc = `${origin}/rest/v1/rpc/capture_shakas`;
const writeRpc = `${origin}/rest/v1/rpc/set_capture_shaka`;
// HERO-5's map highlight is a public read, selected by beach rather than actor.
const highlightRpc = `${origin}/rest/v1/rpc/beach_shaka_highlight`;
const fetchUpstream = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url === deliveryRpc || url.startsWith(`${origin}${mediaStorage}`)) {
    const held = JSON.parse(await readFile(fixture, "utf8"))?.landingCancel;
    if (held) {
      const matchingLookup = held.phase === "lookup" && url === deliveryRpc && init?.method === "POST"
        && typeof init.body === "string" && JSON.parse(init.body).p_media_id === held.id;
      const matchingStorage = held.phase === "storage" && typeof held.renditionPath === "string"
        && new URL(url).pathname === `${mediaStorage}${held.renditionPath.split("/").map(encodeURIComponent).join("/")}`;
      if (matchingLookup || matchingStorage) {
        const activeSignal = init?.signal ?? (input instanceof Request ? input.signal : null);
        if (!activeSignal) throw new Error("Landing clip fetch has no abort signal");
        await appendFile(`${fixture}.log`, `landing-${held.phase}-started\n`, { mode: 0o600 });
        return new Promise((_, reject) => {
          const abort = () => {
            void appendFile(`${fixture}.log`, `landing-${held.phase}-aborted\n`, { mode: 0o600 })
              .then(() => reject(activeSignal.reason), reject);
          };
          if (activeSignal.aborted) abort();
          else activeSignal.addEventListener("abort", abort, { once: true });
        });
      }
    }
  }
  if (url === weeklyRpc && init?.method === "POST") {
    const scope = JSON.parse(await readFile(fixture, "utf8"));
    // This preload runs only in the disposable check launcher.
    if (scope?.weekly) {
      return Response.json({ message: "Synthetic landing weekly read failure" }, { status: 503 });
    }
  }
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
