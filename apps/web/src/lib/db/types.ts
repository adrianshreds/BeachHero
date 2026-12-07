// The server's only door to PostgreSQL for application data.
//
// Every call runs as ONE database role for ONE transaction: the application
// login switches to `anon`, `authenticated` or the published-media reader with
// SET LOCAL ROLE and declares the caller's claims, so the policies and
// SECURITY DEFINER functions in db/migrations decide what each call may see
// or change. The login itself owns nothing and bypasses nothing.

export type DbError = { code?: string; message: string };
export type DbResult<T> = { data: T | null; error: DbError | null };

/** Paths a single short-lived operation may touch; read by the storage policies. */
export type ObjectScope = { upload_path: string } | { publication_source: string } | { rendition_path: string };

export type Actor =
  | { role: "anon" }
  | { role: "authenticated"; account: string; scope?: ObjectScope }
  /** Server-only reader of published renditions; sees no owner and no original. */
  | { role: "reader" }
  /** Tests only: runs as the database owner, which the application login can never become. */
  | { role: "operator" };

export type QueryOptions = {
  signal?: AbortSignal;
  /** Declares the storage operation for policies that name one, e.g. "object.get_authenticated". */
  operation?: string;
};

export interface RpcCall<T = unknown> extends PromiseLike<DbResult<T>> {
  abortSignal(signal: AbortSignal): RpcCall<T>;
  /** At most one row: null for none, an error for more than one. */
  maybeSingle<R = T>(): PromiseLike<DbResult<R>>;
  /** Exactly one row. */
  single<R = T>(): PromiseLike<DbResult<R>>;
  /** Orders the rows of a set-returning function by one of its columns. */
  order(column: string, options?: { ascending?: boolean }): RpcCall<T>;
}

export interface Db {
  readonly actor: Actor;
  /** Calls public.<fn> with named arguments; data has the shape the function returns. */
  rpc<T = unknown>(fn: string, args?: Record<string, unknown>): RpcCall<T>;
  /** Runs one statement under the caller's role and claims. Use $1, $2 ... for every value. */
  query<T = Record<string, unknown>>(text: string, params?: unknown[], options?: QueryOptions): Promise<DbResult<T[]>>;
}

/** What the delete and hide flows need: a way to call functions. */
export type RpcClient = Pick<Db, "rpc">;
