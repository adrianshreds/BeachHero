// Everything --checks prints from other processes passes through here. Known
// generated secrets and credential-shaped text are replaced, workflow commands
// are neutralised and the volume is bounded. A secret that a process encodes or
// splits in an unforeseen way cannot be recognised.
import { open } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";

const redacted = "[redacted]";
const maxLine = 2_000;
const maxBuffered = 64 * 1024;
const known = new Set<string>();

// Registers values for the launcher's own output filter without emitting them.
export function redactSecrets(...values: (string | undefined)[]) {
  for (const value of values) {
    if (!value) continue;
    known.add(value);
    known.add(encodeURIComponent(value));
  }
}

// Registers values for local redaction and, in Actions, for GitHub's own mask.
export function maskSecrets(...values: (string | undefined)[]) {
  redactSecrets(...values);
  for (const value of values) {
    if (!value) continue;
    if (process.env.GITHUB_ACTIONS === "true") {
      console.log(`::add-mask::${value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}`);
    }
  }
}

// For credentials created inside a test process, which cannot be registered.
const shapes: [RegExp, string][] = [
  [/eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/g, redacted],
  [/sb_secret_[\w-]+/g, redacted],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@"']+:[^\s/@"']+@/gi, `$1${redacted}@`],
  [/([?&](?:token|token_hash|code|code_verifier|access_token|refresh_token|client_secret|state)=)[^&\s"'<>]+/gi, `$1${redacted}`],
  [/\b((?:set-cookie|cookie|authorization|apikey)["']?\s*[:=]\s*).+/gi, `$1${redacted}`],
  [/\bBearer\s+[\w.~+/=-]{8,}/g, `Bearer ${redacted}`],
  [/(session_token|bh-link-intent|sb-[\w-]+-auth-token(?:\.\d+)?)=[^;\s"']+/g, `$1=${redacted}`],
  [/\b(?:Reader1|Synthetic1|Replacement2)-[0-9a-f-]{36}/g, redacted],
  [/((?:password|secret|_key|token|token_hash|hashed_token)["']?\s*[:=]\s*["'])[^"'\s]{6,}/gi, `$1${redacted}`],
];

export function sanitizeLine(line: string) {
  let safe = line.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
  // Longest first, so a registered URL goes before the password inside it.
  for (const value of [...known].sort((a, b) => b.length - a.length)) safe = safe.replaceAll(value, redacted);
  for (const [shape, replacement] of shapes) safe = safe.replace(shape, replacement);
  safe = safe.replaceAll("##[", "## [");
  // Only the no-skip guard's own error annotation may reach the runner.
  const command = safe.trimStart();
  if (command.startsWith("::") && !command.startsWith("::error::")) safe = `| ${safe}`;
  // Redaction comes first: truncating earlier could leave part of a secret.
  return safe.length > maxLine ? `${safe.slice(0, maxLine)} [line truncated]` : safe;
}

// Line-buffered so a secret split across chunks is still seen whole. Prints the
// first `head` lines as they arrive and keeps only the last `tail` after that.
export function boundedDiagnostics(write: (line: string) => void, { head = 4_000, tail = 200 } = {}) {
  const decoder = new StringDecoder("utf8");
  const last: string[] = [];
  let buffer = "";
  let oversized = false;
  let count = 0;
  const emit = (line: string) => {
    if (++count <= head) write(line);
    else if (last.push(line) > tail) last.shift();
  };
  const accept = (text: string) => {
    const lines = (buffer + text).split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      emit(oversized || line.length > maxBuffered ? "[oversized line omitted]" : sanitizeLine(line));
      oversized = false;
    }
    if (buffer.length > maxBuffered) {
      buffer = "";
      oversized = true;
    }
  };
  return {
    push: (chunk: Buffer) => accept(decoder.write(chunk)),
    end() {
      accept(decoder.end());
      if (oversized) emit("[oversized line omitted]");
      else if (buffer) emit(sanitizeLine(buffer));
      buffer = "";
      oversized = false;
      const omitted = count - head - last.length;
      if (omitted > 0) write(`[${omitted} lines omitted]`);
      last.splice(0).forEach(write);
    },
  };
}

// The end of a server log, every line prefixed so none can act as a command.
export async function logTail(file: string, { bytes = maxBuffered, lines = 200 } = {}) {
  const handle = await open(file, "r").catch(() => null);
  if (!handle) return "| (unavailable)";
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - bytes);
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(size - start), 0, size - start, start);
    const all = buffer.toString("utf8", 0, bytesRead).replace(/\n$/, "").split("\n");
    // A window that starts mid-line could begin with part of a secret.
    if (start > 0) all.shift();
    const kept = all.slice(-lines);
    if (start > 0 || kept.length < all.length) kept.unshift("[earlier output omitted]");
    return kept.map((line) => `| ${sanitizeLine(line)}`).join("\n");
  } finally {
    await handle.close();
  }
}
