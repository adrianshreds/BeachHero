// Test-only endpoints, always bound to loopback and targeting the disposable stack.
import assert from "node:assert/strict";
import { createServer as createHttpsServer, type ServerOptions } from "node:https";
import { request, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, createServer as createTcpServer, type Server } from "node:net";
import { createSecureContext, TLSSocket } from "node:tls";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify, SignJWT, type JSONWebKeySet } from "jose";
import { pinnedFetch } from "../../src/lib/loopback-policy.ts";

const bind = async (server: Server, port: number) => {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  return server;
};

function forward(source: IncomingMessage, target: ServerResponse, origin: string, headers: IncomingHttpHeaders) {
  const url = new URL(source.url ?? "/", origin);
  if (url.origin !== origin) { target.writeHead(400).end(); return; }
  const upstream = request(url, { method: source.method, headers }, (response) => {
    target.writeHead(response.statusCode ?? 502, response.headers);
    response.pipe(target);
  });
  target.once("close", () => upstream.destroy());
  upstream.once("error", (error: NodeJS.ErrnoException) => {
    if (!target.headersSent && !target.destroyed) {
      console.error(`Synthetic proxy could not reach its upstream (${error.code ?? "unknown"})`);
      target.writeHead(502).end();
    } else target.destroy();
  });
  source.pipe(upstream);
}

export async function fixtureIngress(tls: ServerOptions, port: number, internal: string, ingressKey: string, publicHost: string) {
  return bind(createHttpsServer(tls, (source, target) => {
    if (source.headers.host !== publicHost || !source.socket.remoteAddress) { target.writeHead(421).end(); return; }
    const headers: IncomingHttpHeaders = {};
    for (const [name, value] of Object.entries(source.headers)) {
      if (!/^(?:forwarded|x-forwarded-|x-beachhero-)/.test(name)) headers[name] = value;
    }
    headers["x-forwarded-host"] = publicHost;
    headers["x-forwarded-proto"] = "https";
    headers["x-beachhero-ingress-key"] = ingressKey;
    headers["x-beachhero-client-ip"] = source.socket.remoteAddress;
    forward(source, target, internal, headers);
  }), port);
}

export async function fixtureGateway({ tls, port, internal, issuer, audience, appInternal, signingKey, ingressKey }: {
  tls: ServerOptions; port: number; internal: string; issuer: string; audience: string; appInternal: string; signingKey: string; ingressKey: string;
}) {
  const get = pinnedFetch(appInternal);
  const key = new TextEncoder().encode(signingKey);
  let signingKeys: ReturnType<typeof createLocalJWKSet> | undefined;
  const roles = new Set<string>();
  const server = await bind(createHttpsServer(tls, async (source, target) => {
    const headers = { ...source.headers };
    try {
      const credential = /^Bearer (.+)$/.exec(headers.authorization ?? "")?.[1];
      if (credential?.startsWith("ey") && decodeProtectedHeader(credential).alg === "RS256") {
        if (!signingKeys) {
          const jwks = await get("/api/auth/jwks", { headers: {
            "x-beachhero-ingress-key": ingressKey, "x-beachhero-client-ip": "127.0.0.1",
          } });
          assert.ok(jwks.ok);
          signingKeys = createLocalJWKSet(await jwks.json() as JSONWebKeySet);
        }
        const { payload } = await jwtVerify(credential, signingKeys, { issuer, audience, algorithms: ["RS256"] });
        assert.ok(payload.role === "authenticated" || payload.role === "beachhero_media_reader");
        roles.add(payload.role);
        // Only the fixture converts the already verified asymmetric token into
        // the disposable CLI gateway format. Hosted code sends the original.
        headers.authorization = "Bearer " + await new SignJWT(payload).setProtectedHeader({ alg: "HS256" }).sign(key);
      }
      forward(source, target, internal, headers);
    } catch {
      target.writeHead(401).end();
    }
  }), port);
  return { server, roles };
}

export async function fixturePgTls(tls: ServerOptions, port: number, upstreamPort: number) {
  const context = createSecureContext(tls);
  return bind(createTcpServer((socket) => {
    socket.once("error", () => socket.destroy());
    socket.once("data", (initial) => {
      // Exact PostgreSQL SSLRequest. Refuse the cleartext startup protocol.
      if (initial.length !== 8 || initial.readUInt32BE() !== 8 || initial.readUInt32BE(4) !== 80877103) {
        socket.destroy();
        return;
      }
      socket.write("S");
      const downstream = new TLSSocket(socket, { isServer: true, secureContext: context });
      const upstream = connect(upstreamPort, "127.0.0.1");
      downstream.on("error", () => upstream.destroy());
      upstream.on("error", () => downstream.destroy());
      downstream.on("close", () => upstream.destroy());
      upstream.on("close", () => downstream.destroy());
      downstream.pipe(upstream).pipe(downstream);
    });
  }), port);
}
