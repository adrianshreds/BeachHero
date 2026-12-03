// Development process only. Next.js must never import or trace this module.
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { createRemoteJWKSet, jwtVerify, SignJWT } from "jose";
import { loopbackOrigin, pinnedFetch } from "../src/lib/loopback-policy.ts";
import { customFetch } from "jose";
import { DATA_SCOPE, dataAudience, oidcIssuer, READER_ROLE, READER_SCOPE, requiredEnv } from "../src/lib/better-auth/config.ts";

const issuer = oidcIssuer();
const listener = new URL(loopbackOrigin(requiredEnv("BEACHHERO_TOKEN_BRIDGE_ORIGIN"), "BEACHHERO_TOKEN_BRIDGE_ORIGIN"));
if (listener.hostname !== "127.0.0.1" || !listener.port || new URL(issuer).hostname !== "127.0.0.1") {
  throw new Error("Use a dedicated loopback token bridge");
}
const bridgeKey = Buffer.from(`Bearer ${requiredEnv("BEACHHERO_TOKEN_BRIDGE_KEY")}`);
const jwtSecret = new TextEncoder().encode(requiredEnv("BEACHHERO_LOCAL_JWT_SECRET"));
const reader = requiredEnv("BEACHHERO_READER_CLIENT_ID");
const keys = createRemoteJWKSet(new URL("/api/auth/jwks", issuer), { [customFetch]: pinnedFetch(issuer) });
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const server = createServer(async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  const authorization = Buffer.from(request.headers.authorization ?? "");
  if (request.method !== "POST" || request.url !== "/exchange" ||
      authorization.length !== bridgeKey.length || !timingSafeEqual(authorization, bridgeKey)) {
    response.writeHead(404).end();
    return;
  }

  const parts: Buffer[] = [];
  let length = 0;
  try {
    for await (const part of request) {
      length += part.length;
      if (length > 8192) {
        response.writeHead(413).end();
        return;
      }
      parts.push(part);
    }
    const { payload } = await jwtVerify(Buffer.concat(parts).toString(), keys, {
      issuer, audience: dataAudience(), algorithms: ["RS256"], requiredClaims: ["iat", "exp"],
    });
    const owner = payload.role === "authenticated" && payload.scope === DATA_SCOPE &&
      typeof payload.sub === "string" && uuid.test(payload.sub);
    const publisher = payload.role === READER_ROLE && payload.scope === READER_SCOPE && payload.client_id === reader;
    if (!owner && !publisher) throw new Error("Wrong token purpose");

    const token = await new SignJWT(payload).setProtectedHeader({ alg: "HS256", typ: "JWT" }).sign(jwtSecret);
    response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end(token);
  } catch {
    response.writeHead(400).end();
  }
});
server.requestTimeout = 10_000;
server.headersTimeout = 5_000;
server.listen(Number(listener.port), listener.hostname, () => console.log("Private token bridge listening"));
