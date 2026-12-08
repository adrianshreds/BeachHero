// A throw-away local SMTP inbox for the app's fixture mail mode (plain SMTP on loopback, no TLS, no
// login). It records what the app sends and sends nothing anywhere. Replaces the Mailpit container.
import { createServer, type Server, type Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { parseMessage, type Received } from "./synthetic-smtp.mts";

export type Inbox = {
  port: number;
  messages: Received[];
  /** Addresses (lower case) this inbox turns away at RCPT with a 550, the way a failing mail server would. */
  refuse: Set<string>;
  /** Every message addressed to this exact address, oldest first. */
  to(email: string): Received[];
  /** The next message to `email` after the first `skip` ones. Polls up to ten seconds. */
  waitFor(email: string, skip?: number): Promise<Received>;
  close(): Promise<void>;
};

export async function startPlainInbox(): Promise<Inbox> {
  const messages: Received[] = [];
  const refuse = new Set<string>();
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let buffer = "", data: string[] | null = null, from = "", to: string[] = [];
    const say = (line: string) => socket.write(`${line}\r\n`);
    say("220 inbox ESMTP");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      let end;
      while ((end = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data) {
          if (line === ".") {
            messages.push(parseMessage(data.join("\r\n"), { from, to }));
            data = null;
            say("250 queued");
          } else data.push(line.startsWith("..") ? line.slice(1) : line);
          continue;
        }
        const [command, ...rest] = line.split(" ");
        switch (command.toUpperCase()) {
          case "EHLO": case "HELO": say("250-inbox"); say("250 8BITMIME"); break;
          case "MAIL": from = /<([^>]*)>/.exec(rest.join(" "))?.[1] ?? ""; to = []; say("250 ok"); break;
          case "RCPT": {
            const address = /<([^>]*)>/.exec(rest.join(" "))?.[1] ?? "";
            if (refuse.has(address.toLowerCase())) { say("550 mailbox unavailable"); break; }
            to.push(address);
            say("250 ok");
            break;
          }
          case "DATA": data = []; say("354 go ahead"); break;
          case "RSET": case "NOOP": say("250 ok"); break;
          case "QUIT": say("221 bye"); socket.end(); break;
          default: say("500 unknown");
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const forAddress = (email: string) => messages.filter((message) => message.to.some((to) => to.toLowerCase() === email.toLowerCase()));
  return {
    port, messages, refuse,
    to: forAddress,
    async waitFor(email, skip = 0) {
      for (let attempt = 0; attempt < 40; attempt++) {
        const found = forAddress(email)[skip];
        if (found) return found;
        await delay(250);
      }
      throw new Error("The local inbox did not receive the expected message");
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
