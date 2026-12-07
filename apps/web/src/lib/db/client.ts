import type { Pool } from "pg";
import type { Actor, Db, DbError, DbResult, QueryOptions, RpcCall } from "./types.ts";

const ROLE: Record<Actor["role"], string> = { anon: "anon", authenticated: "authenticated", reader: "beachhero_media_reader" };
const READER_SUBJECT = "00000000-0000-4000-8000-000000000000";
const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

/** The claims a transaction runs with; the policies read them through auth.jwt(). */
export function claimsFor(actor: Actor): Record<string, unknown> {
  switch (actor.role) {
    case "anon":
      return { role: "anon" };
    case "reader":
      return { role: ROLE.reader, scope: "beachhero:published", sub: READER_SUBJECT };
    case "authenticated":
      return { role: "authenticated", sub: actor.account, scope: "beachhero:data", ...actor.scope };
  }
}

function toError(error: unknown): DbError {
  const { code, message } = error as { code?: unknown; message?: unknown };
  return { code: typeof code === "string" ? code : undefined, message: typeof message === "string" ? message : "Database error" };
}

class Aborted extends Error {
  code = "ABORT";
}

type Shape = { set: boolean; void: boolean };
const shapes = new WeakMap<Pool, Map<string, Promise<Shape>>>();

function shapeOf(pool: Pool, fn: string): Promise<Shape> {
  let known = shapes.get(pool);
  if (!known) shapes.set(pool, (known = new Map()));
  let shape = known.get(fn);
  if (!shape) {
    shape = pool.query<{ proretset: boolean; is_void: boolean }>(
      `select p.proretset, p.prorettype = 'pg_catalog.void'::regtype as is_void
         from pg_catalog.pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = $1 limit 1`, [fn],
    ).then(({ rows: [row] }) => {
      if (!row) throw Object.assign(new Error(`Unknown function ${fn}`), { code: "42883" });
      return { set: row.proretset, void: row.is_void };
    });
    shape.catch(() => known.delete(fn));
    known.set(fn, shape);
  }
  return shape;
}

export function createDb(pool: Pool, actor: Actor): Db {
  return build(pool, claimsFor(actor), ROLE[actor.role]);
}

/**
 * Tests and operator tools only: runs as the database owner over a pool that logs in as the owner.
 * No application code names this function (scripts/source-policy.test.mts fails the build if one
 * does), and it refuses to run inside the production server process.
 */
export function createOwnerDb(pool: Pool): Db {
  if (process.env.NODE_ENV === "production") throw new Error("The owner database handle is not available to the application");
  return build(pool, { role: "service_role" }, "postgres");
}

function build(pool: Pool, claims: Record<string, unknown>, dbRole: string): Db {
  async function run(text: string, params: unknown[], { signal, operation }: QueryOptions = {}) {
    if (signal?.aborted) throw new Aborted("aborted");
    const client = await pool.connect();
    let discard = false;
    let aborted: (() => void) | undefined;
    const work = (async () => {
      await client.query("begin");
      await client.query(
        // The role switches last: the declarations are made while the login still may make them.
        "select set_config('request.jwt.claims', $1, true), set_config('storage.operation', $2, true), set_config('role', $3, true)",
        [JSON.stringify(claims), operation ?? "", dbRole],
      );
      const result = await client.query(text, params);
      await client.query("commit");
      return result;
    })();
    const cancelled = new Promise<never>((_, reject) => {
      aborted = () => {
        discard = true;
        // Best effort: ask the server to stop, then drop the connection.
        void pool.query("select pg_cancel_backend($1)", [(client as unknown as { processID: number }).processID]).catch(() => {});
        reject(new Aborted("aborted"));
      };
      signal?.addEventListener("abort", aborted, { once: true });
    });
    try {
      return await Promise.race([work, cancelled]);
    } catch (error) {
      if (!discard) await client.query("rollback").catch(() => { discard = true; });
      throw error;
    } finally {
      if (aborted) signal?.removeEventListener("abort", aborted);
      // A query that was still running when the caller left is not trusted to finish cleanly.
      if (discard) void work.catch(() => {});
      client.release(discard);
    }
  }

  async function query<T>(text: string, params: unknown[] = [], options?: QueryOptions): Promise<DbResult<T[]>> {
    try {
      const { rows } = await run(text, params, options);
      return { data: rows as T[], error: null };
    } catch (error) {
      return { data: null, error: toError(error) };
    }
  }

  function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}, state: { signal?: AbortSignal; order?: string } = {}): RpcCall<T> {
    const execute = async <R>(mode: "all" | "maybe" | "single"): Promise<DbResult<R>> => {
      try {
        if (!IDENTIFIER.test(fn)) throw Object.assign(new Error("Invalid function name"), { code: "42883" });
        const names = Object.keys(args).filter((name) => args[name] !== undefined);
        if (names.some((name) => !IDENTIFIER.test(name))) throw Object.assign(new Error("Invalid argument name"), { code: "42703" });
        const shape = await shapeOf(pool, fn);
        const order = state.order && shape.set ? ` order by ${state.order}` : "";
        const call = `select * from public."${fn}"(${names.map((name, i) => `${name} => $${i + 1}`).join(", ")})${order}`;
        const { rows, fields } = await run(call, names.map((name) => args[name]), { signal: state.signal });
        let data: unknown;
        if (shape.set) data = rows;
        else if (shape.void) data = null;
        else data = rows[0]?.[fields[0].name] ?? null;
        if (mode === "all") return { data: data as R, error: null };
        const list = Array.isArray(data) ? data : data === null ? [] : [data];
        if (list.length > 1 || (mode === "single" && list.length === 0)) {
          return { data: null, error: { code: "PGRST116", message: "Expected a single row" } };
        }
        return { data: (list[0] ?? null) as R | null, error: null };
      } catch (error) {
        return { data: null, error: toError(error) };
      }
    };
    return {
      abortSignal: (signal) => rpc<T>(fn, args, { ...state, signal }),
      order: (column, { ascending = true } = {}) => {
        if (!IDENTIFIER.test(column)) throw new Error("Invalid column name");
        // Repeated calls add tie-breakers, as in `.order("a").order("b")`.
        const term = `"${column}" ${ascending ? "asc" : "desc"}`;
        return rpc<T>(fn, args, { ...state, order: state.order ? `${state.order}, ${term}` : term });
      },
      maybeSingle: <R = T>() => execute<R>("maybe"),
      single: <R = T>() => execute<R>("single"),
      then: (onfulfilled, onrejected) => execute<T>("all").then(onfulfilled, onrejected),
    };
  }

  return { rpc: (fn, args) => rpc(fn, args), query };
}
