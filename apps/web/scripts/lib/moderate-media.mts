// The logic of scripts/moderate-media.mts (HERO-33), kept apart from process start-up so the unit
// tests can drive it with a fake database and store. Nothing here prints a database URL, an error
// message from the database, an owner id or an email: output is built only from the fields below.
import { existsSync } from "node:fs";
import pg from "pg";
import { revokeHiddenMediaLinks } from "../../src/lib/media/hide.ts";
import { HIDE_REASON_NOT_SURF, UNHIDE_REASON_DEFAULT, validReason } from "../../src/lib/media/moderation-reasons.ts";
import { isUuid } from "../../src/lib/media/rules.ts";
import { unhideMediaFlow } from "../../src/lib/media/unhide.ts";
import { liveObjectPath, type ObjectStore } from "../../src/lib/storage/object-store.ts";

export const RESTORE_MARKER = "/var/lib/beachhero/RESTORE-IN-PROGRESS";
export const DEFAULT_LIMIT = 200;
export const MAX_LIMIT = 1000;

export type Command =
  | { command: "list-published"; limit: number; after: { publishedAt: string; id: string } | null; json: boolean }
  | { command: "hide"; id: string; reason: string; overrideUnhide: boolean; json: boolean }
  | { command: "unhide"; id: string; reason: string; json: boolean };

export type Usage = { usage: string };

export const USAGE = [
  "Usage (BEACHHERO_OPERATOR_DB_URL and BEACHHERO_MEDIA_ROOT come from the environment only):",
  "  npm run -s moderate-media -- list-published [--limit 200] [--after <cursor>] [--json]",
  "  npm run -s moderate-media -- hide --id <uuid> [--reason \"...\"] [--override-unhide] [--json]",
  "  npm run -s moderate-media -- unhide --id <uuid> [--reason \"...\"] [--json]",
].join("\n");

// <published_at as UTC ISO with microseconds>|<media id>, exactly as list-published prints it.
const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z)\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const FLAGS: Record<Command["command"], Record<string, "value" | "flag">> = {
  "list-published": { "--limit": "value", "--after": "value", "--json": "flag" },
  hide: { "--id": "value", "--reason": "value", "--override-unhide": "flag", "--json": "flag" },
  unhide: { "--id": "value", "--reason": "value", "--json": "flag" },
};

/** Parses the arguments after the script name. Anything unknown, repeated or malformed is a usage error. */
export function parseArgs(argv: readonly string[]): Command | Usage {
  const [name, ...rest] = argv;
  if (name !== "list-published" && name !== "hide" && name !== "unhide") return { usage: "unknown command" };
  const allowed = FLAGS[name];
  const values = new Map<string, string | true>();
  for (let i = 0; i < rest.length; i += 1) {
    let arg = rest[i];
    let inline: string | undefined;
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq > 0) { inline = arg.slice(eq + 1); arg = arg.slice(0, eq); }
    const type = Object.prototype.hasOwnProperty.call(allowed, arg) ? allowed[arg] : undefined;
    if (!type) return { usage: `unknown option for ${name}` };
    if (values.has(arg)) return { usage: `${arg} given twice` };
    if (type === "flag") {
      if (inline !== undefined) return { usage: `${arg} takes no value` };
      values.set(arg, true);
      continue;
    }
    const value = inline ?? rest[++i];
    if (value === undefined) return { usage: `${arg} needs a value` };
    values.set(arg, value);
  }
  const json = values.get("--json") === true;
  if (name === "list-published") {
    const rawLimit = values.get("--limit");
    const limit = rawLimit === undefined ? DEFAULT_LIMIT : /^[0-9]{1,4}$/.test(String(rawLimit)) ? Number(rawLimit) : NaN;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { usage: `--limit must be a whole number from 1 to ${MAX_LIMIT}` };
    const rawAfter = values.get("--after");
    let after = null;
    if (rawAfter !== undefined) {
      const match = String(rawAfter).match(CURSOR);
      if (!match || !Number.isFinite(Date.parse(match[1]))) return { usage: "--after must be a cursor printed by list-published" };
      after = { publishedAt: match[1], id: match[2].toLowerCase() };
    }
    return { command: name, limit, after, json };
  }
  const id = values.get("--id");
  if (typeof id !== "string" || !isUuid(id)) return { usage: "--id must be a media UUID" };
  const given = values.get("--reason");
  const reason = typeof given === "string" ? given.trim() : name === "hide" ? HIDE_REASON_NOT_SURF : UNHIDE_REASON_DEFAULT;
  if (!validReason(reason)) return { usage: "--reason must be 3 to 500 characters" };
  if (name === "hide") return { command: name, id: id.toLowerCase(), reason, overrideUnhide: values.get("--override-unhide") === true, json };
  return { command: name, id: id.toLowerCase(), reason, json };
}

/** Whether --json was asked for, for refusals found before the arguments are parsed. */
export function wantsJson(argv: readonly string[]) {
  return argv.includes("--json");
}

/** Where pg will connect for this URL, resolved by pg itself (query `host=`, PGHOST and its default
 *  included). Building a client opens no connection. */
export function databaseHost(url: string): string {
  const client = new pg.Client({ connectionString: url }) as unknown as { connectionParameters: { host?: unknown } };
  return String(client.connectionParameters.host ?? "");
}

export function loopbackHost(host: string) {
  if (host.startsWith("/")) return !host.includes("\0");
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host.toLowerCase());
}

export function environmentName(env: NodeJS.ProcessEnv) {
  const value = env.BEACHHERO_DEPLOYMENT?.trim() ?? "";
  return /^[a-z0-9][a-z0-9-]{0,39}$/i.test(value) ? value : "unknown";
}

export type Output = { exit: 0 | 1 | 2; body: Record<string, unknown> };

/** Refusals that need no database: a restore in progress, a remote database, missing settings. */
export function preflight(env: NodeJS.ProcessEnv, marker = RESTORE_MARKER): Output | { url: string; root: string } {
  if (existsSync(marker)) return { exit: 1, body: { ok: false, code: "failed", detail: "restore_in_progress" } };
  const url = env.BEACHHERO_OPERATOR_DB_URL ?? "";
  const root = env.BEACHHERO_MEDIA_ROOT?.trim() ?? "";
  if (!url || !root.startsWith("/") || root.includes("\0")) {
    return { exit: 2, body: { ok: false, code: "usage", detail: "BEACHHERO_OPERATOR_DB_URL and an absolute BEACHHERO_MEDIA_ROOT are required in the environment" } };
  }
  let host: string;
  try {
    host = databaseHost(url);
  } catch {
    return { exit: 2, body: { ok: false, code: "usage", detail: "BEACHHERO_OPERATOR_DB_URL is not a valid connection string" } };
  }
  if (!loopbackHost(host)) return { exit: 1, body: { ok: false, code: "failed", detail: "database_not_local" } };
  return { url, root };
}

type Queryable = Pick<pg.Pool, "query">;
type RpcResult = { data: unknown; error: { code?: string } | null };

// The app flows (hide.ts, unhide.ts) name the moderator functions; the operator tool runs the same
// steps through the operator functions, which have no signed-in moderator to check. Fixed statements
// only: a flow can reach nothing else.
const OPERATOR_CALLS: Record<string, { sql: string; set: boolean; reason?: boolean }> = {
  hidden_media_files: { sql: "select kind, object_id from beachhero_private.operator_hidden_media_files($1)", set: true },
  finish_hidden_media_relocation: { sql: "select beachhero_private.operator_finish_hidden_media_relocation($1) as value", set: false },
  unhide_media_check: { sql: "select beachhero_private.operator_unhide_media_check($1) as value", set: false },
  unhide_media_files: { sql: "select kind, object_id from beachhero_private.operator_unhide_media_files($1)", set: true },
  finish_unhide_media: { sql: "select beachhero_private.operator_finish_unhide_media($1, $2) as value", set: false, reason: true },
};

export function operatorClient<S>(db: Queryable, store: S) {
  return {
    store,
    async rpc(fn: string, args: Record<string, unknown>): Promise<RpcResult> {
      const call = Object.prototype.hasOwnProperty.call(OPERATOR_CALLS, fn) ? OPERATOR_CALLS[fn] : undefined;
      if (!call) return { data: null, error: { code: "42883" } };
      try {
        const params = call.reason ? [args.p_media_id, args.p_reason ?? null] : [args.p_media_id];
        const { rows } = await db.query(call.sql, params);
        return { data: call.set ? rows : rows[0]?.value ?? null, error: null };
      } catch (error) {
        const code = (error as { code?: unknown })?.code;
        return { data: null, error: { code: typeof code === "string" ? code : "XX000" } };
      }
    },
  };
}
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : value === null || value === undefined ? null : String(value);

export async function listPublished(db: Queryable, store: Pick<ObjectStore, "stat">, root: string, environment: string,
  limit: number, after: { publishedAt: string; id: string } | null): Promise<Output> {
  const { rows } = await db.query<{
    media_id: string; beach_id: string; kind: string; caption: string | null; published_at: string; expires_at: string;
    preview_object_id: string | null; preview_content_type: string | null;
  }>(
    `select f.media_id, f.beach_id, f.kind, f.caption,
            to_char(f.published_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as published_at,
            to_char(f.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as expires_at,
            f.preview_object_id, f.preview_content_type
       from beachhero_private.operator_published_media($1, $2, $3) f
      order by f.published_at, f.media_id`,
    [limit + 1, after?.publishedAt ?? null, after?.id ?? null],
  );
  const page = rows.slice(0, limit);
  const items = [];
  for (const row of page) {
    let preview = null;
    if (row.preview_object_id && row.preview_content_type && isUuid(row.preview_object_id)
      && await store.stat("rendition", row.preview_object_id)) {
      preview = { path: liveObjectPath(root, "rendition", row.preview_object_id), contentType: row.preview_content_type };
    }
    items.push({
      mediaId: row.media_id, beachId: row.beach_id, kind: row.kind, untrustedCaption: row.caption,
      publishedAt: row.published_at, expiresAt: row.expires_at, preview,
    });
  }
  const last = page.at(-1);
  const nextCursor = rows.length > limit && last ? `${last.published_at}|${last.media_id}` : null;
  return { exit: 0, body: { ok: true, environment, items, nextCursor } };
}

const HIDE_REFUSALS = new Set(["not_found", "not_published", "expired", "deleting", "previously_unhidden"]);

export async function hide(db: Queryable, store: Pick<ObjectStore, "quarantine" | "unquarantine">, environment: string,
  id: string, reason: string, overrideUnhide: boolean): Promise<Output> {
  const { rows } = await db.query<{ result: string; beach_id: string | null; kind: string | null; hidden_reason: string | null; hidden_at: Date | null }>(
    "select * from beachhero_private.operator_hide_media($1, $2, $3)", [id, reason, overrideUnhide],
  );
  const row = rows[0];
  if (!row) return { exit: 1, body: { ok: false, code: "failed" } };
  if (HIDE_REFUSALS.has(row.result)) return { exit: 1, body: { ok: false, code: row.result } };
  if (row.result !== "hidden" && row.result !== "already_hidden") return { exit: 1, body: { ok: false, code: "failed" } };
  const fields = { mediaId: id, beachId: row.beach_id, kind: row.kind, hiddenReason: row.hidden_reason, hiddenAt: iso(row.hidden_at), environment };
  const moved = await revokeHiddenMediaLinks(operatorClient(db, store), id);
  if (moved.ok) return { exit: 0, body: { ok: true, result: row.result, ...fields } };
  if (moved.code === "revoke_pending") return { exit: 1, body: { ok: false, code: "revoke_pending", ...fields } };
  // Unhidden by someone else while the files moved: the item is published, never a block. When a file
  // could not be confirmed back live, `unhide --id` puts it back.
  return { exit: 1, body: { ok: false, code: "failed", detail: moved.filesLive ? "unhidden_meanwhile" : "unhidden_meanwhile_restore_needed" } };
}

export async function unhide(db: Queryable, store: Pick<ObjectStore, "quarantine" | "unquarantine" | "stat">, environment: string,
  id: string, reason: string): Promise<Output> {
  const outcome = await unhideMediaFlow(operatorClient(db, store), id, reason);
  if (outcome.ok) return { exit: 0, body: { ok: true, result: outcome.result, mediaId: id, environment } };
  const code = outcome.code === "forbidden" ? "failed" : outcome.code;
  return { exit: 1, body: { ok: false, code } };
}

export async function run(command: Command, db: Queryable, store: ObjectStore, root: string, environment: string): Promise<Output> {
  try {
    if (command.command === "list-published") return await listPublished(db, store, root, environment, command.limit, command.after);
    if (command.command === "hide") return await hide(db, store, environment, command.id, command.reason, command.overrideUnhide);
    return await unhide(db, store, environment, command.id, command.reason);
  } catch {
    // The database's own message may name a host or a role: never printed.
    return { exit: 1, body: { ok: false, code: "failed" } };
  }
}

// Terminal control (C1, including CSI) and bidirectional override characters, which JSON.stringify
// leaves as they are: escaped in the plain text output so a caption cannot steer the operator's terminal
// or reorder what the operator reads.
const UNSAFE_TEXT = /[\u0080-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const escapeText = (text: string) => text.replace(UNSAFE_TEXT, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** The one JSON object, or a short plain summary for a person at a terminal. */
export function render(body: Record<string, unknown>, json: boolean): string {
  if (json) return JSON.stringify(body);
  return escapeText(renderText(body));
}

function renderText(body: Record<string, unknown>): string {
  if (body.ok !== true) {
    const detail = typeof body.detail === "string" ? ` (${body.detail})` : "";
    return `refused: ${String(body.code)}${detail}`;
  }
  if (Array.isArray(body.items)) {
    const lines = (body.items as Record<string, unknown>[]).map((item) => [
      item.mediaId, item.kind, item.publishedAt,
      (item.preview as { path?: string } | null)?.path ?? "no-preview",
      `caption=${JSON.stringify(item.untrustedCaption)}`,
    ].join("  "));
    lines.push(`environment: ${String(body.environment)}  items: ${lines.length}  next: ${String(body.nextCursor ?? "none")}`);
    return lines.join("\n");
  }
  return `${String(body.result)}: ${String(body.mediaId)} (environment: ${String(body.environment)})`;
}
