// A throw-away SMTP server for tests: TLS only (implicit or after STARTTLS),
// password login, and a record of what it was given. It sends nothing anywhere.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSecureContext, TLSSocket, createServer as createTlsServer, type TLSSocket as Tls } from "node:tls";

export type Received = { from: string; to: string[]; subject: string; text: string; html: string; raw: string };
export type Synthetic = {
  port: number; ca: string; caFile: string; messages: Received[]; plaintextAttempts: number; authFailures: number; connections: number;
  /** Changes the accepted password, to rehearse a credential that stops working. */
  setPassword(pass: string): void;
  close(): Promise<void>;
};
type Options = {
  mode: "implicit" | "starttls"; user: string; pass: string;
  silent?: boolean; // accept connections and say nothing, to test timeouts
  refuseRecipients?: boolean;
  hideStarttls?: boolean; // a server that would let a client stay in plain text
};

export function selfSignedCertificate(names = "IP:127.0.0.1,DNS:localhost") {
  const dir = mkdtempSync(join(tmpdir(), "beachhero-synthetic-smtp-"));
  const key = join(dir, "key.pem"), cert = join(dir, "cert.pem");
  const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert,
    "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", `subjectAltName=${names}`], { encoding: "utf8" });
  if (made.status !== 0) throw new Error("openssl could not make the synthetic certificate");
  const result = { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8"), dir };
  return result;
}

function decodeBody(headers: string, body: string) {
  const encoding = /^content-transfer-encoding:\s*(\S+)/im.exec(headers)?.[1]?.toLowerCase();
  if (encoding === "base64") return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  if (encoding === "quoted-printable") {
    const bytes = body.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    return Buffer.from(bytes, "latin1").toString("utf8");
  }
  return body;
}

function decodeHeader(value: string) {
  return value.replace(/\r?\n[ \t]+/g, " ").replace(/=\?utf-8\?([bq])\?([^?]*)\?=/gi, (_, kind: string, text: string) =>
    kind.toLowerCase() === "b" ? Buffer.from(text, "base64").toString("utf8")
      : Buffer.from(text.replace(/_/g, " ").replace(/=([0-9A-F]{2})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8"));
}

export function parseMessage(raw: string, envelope: { from: string; to: string[] }): Received {
  const split = raw.indexOf("\r\n\r\n");
  const headers = raw.slice(0, split), body = raw.slice(split + 4);
  const header = (name: string) => decodeHeader(new RegExp(`^${name}:[ \\t]*((?:.*)(?:\\r?\\n[ \\t].*)*)`, "im").exec(headers)?.[1] ?? "");
  const found = { text: "", html: "" };
  const walk = (partHeaders: string, partBody: string) => {
    const type = /^content-type:\s*([^;\r\n]+)/im.exec(partHeaders)?.[1]?.toLowerCase() ?? "text/plain";
    const boundary = /boundary="?([^";\r\n]+)"?/i.exec(partHeaders)?.[1];
    if (type.startsWith("multipart/") && boundary) {
      for (const part of partBody.split(`--${boundary}`).slice(1)) {
        if (part.startsWith("--")) break;
        const at = part.indexOf("\r\n\r\n");
        walk(part.slice(0, at), part.slice(at + 4).replace(/\r\n$/, ""));
      }
    } else if (type === "text/plain") found.text = decodeBody(partHeaders, partBody);
    else if (type === "text/html") found.html = decodeBody(partHeaders, partBody);
  };
  walk(headers, body);
  return { ...envelope, subject: header("subject"), ...found, raw };
}

export async function startSyntheticSmtp(options: Options): Promise<Synthetic> {
  const certificate = selfSignedCertificate();
  const context = createSecureContext({ key: certificate.key, cert: certificate.cert });
  const state: Synthetic = {
    port: 0, ca: certificate.cert, caFile: join(certificate.dir, "cert.pem"), messages: [], plaintextAttempts: 0, authFailures: 0, connections: 0,
    setPassword(pass) { options.pass = pass; },
    async close() {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const socket of sockets) socket.destroy();
      await closed;
      rmSync(certificate.dir, { recursive: true, force: true });
    },
  };
  const sockets = new Set<Socket>();

  function session(initial: Socket | Tls, secure: boolean) {
    let socket = initial, buffer = "", data: string[] | null = null, from = "", to: string[] = [];
    let login: "user" | "pass" | "plain" | null = null, name = "", authed = false;
    const say = (line: string) => socket.write(`${line}\r\n`);
    sockets.add(initial);
    state.connections++;
    if (options.silent) return;
    say("220 synthetic ESMTP");
    const handle = (line: string) => {
      if (data) {
        if (line === ".") {
          state.messages.push(parseMessage(data.join("\r\n"), { from, to }));
          data = null;
          say("250 queued");
        } else data.push(line.startsWith("..") ? line.slice(1) : line);
        return;
      }
      if (login) {
        const kind = login;
        if (kind === "plain") {
          const [, u, p] = Buffer.from(line, "base64").toString().split("\0");
          login = null;
          return finishAuth(u, p);
        }
        if (kind === "user") { name = Buffer.from(line, "base64").toString(); login = "pass"; return say("334 UGFzc3dvcmQ6"); }
        login = null;
        return finishAuth(name, Buffer.from(line, "base64").toString());
      }
      const [command, ...rest] = line.split(" ");
      switch (command.toUpperCase()) {
        case "EHLO": case "HELO": {
          say("250-synthetic");
          if (!secure && options.mode === "starttls" && !options.hideStarttls) say("250-STARTTLS");
          if (secure) say("250-AUTH PLAIN LOGIN");
          return say("250 8BITMIME");
        }
        case "STARTTLS": {
          if (secure || options.mode !== "starttls" || options.hideStarttls) return say("502 not offered");
          say("220 ready");
          socket = new TLSSocket(socket as Socket, { isServer: true, secureContext: context });
          secure = true; buffer = "";
          sockets.add(socket);
          socket.on("data", receive);
          socket.on("error", () => undefined);
          return;
        }
        case "AUTH": {
          if (!secure) { state.plaintextAttempts++; return say("530 TLS required"); }
          if (rest[0]?.toUpperCase() === "PLAIN") {
            if (rest[1]) { const [, u, p] = Buffer.from(rest[1], "base64").toString().split("\0"); return finishAuth(u, p); }
            login = "plain"; return say("334 ");
          }
          login = "user"; return say("334 VXNlcm5hbWU6");
        }
        case "MAIL": if (!authed) return say("530 authenticate first"); from = /<([^>]*)>/.exec(rest.join(" "))?.[1] ?? ""; to = []; return say("250 ok");
        case "RCPT": {
          if (options.refuseRecipients) return say("550 recipient refused");
          to.push(/<([^>]*)>/.exec(rest.join(" "))?.[1] ?? ""); return say("250 ok");
        }
        case "DATA": data = []; return say("354 go ahead");
        case "RSET": return say("250 ok");
        case "NOOP": return say("250 ok");
        case "QUIT": say("221 bye"); return socket.end();
        default: return say("500 unknown");
      }
    };
    function finishAuth(u: string, p: string) {
      if (u === options.user && p === options.pass) { authed = true; return say("235 welcome"); }
      state.authFailures++;
      return say("535 credentials refused");
    }
    function receive(chunk: Buffer) {
      buffer += chunk.toString("latin1");
      let end;
      while ((end = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        handle(line);
      }
    }
    socket.on("data", receive);
    socket.on("error", () => undefined);
  }

  const server: Server = options.mode === "implicit"
    ? createTlsServer({ key: certificate.key, cert: certificate.cert }, (socket) => session(socket, true))
    : createServer((socket) => session(socket, false));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  state.port = (server.address() as { port: number }).port;
  return state;
}
