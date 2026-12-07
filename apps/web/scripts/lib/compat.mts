// A small supabase-js-shaped facade over the Db layer, ONLY so the older lifecycle suites keep their
// assertions while they are ported: client.from(t).select/insert/update/delete + eq/neq/in/is/order/limit,
// .single()/.maybeSingle(), client.schema(s).from(t), client.rpc(...). Every statement still runs under the
// actor's real role and claims, so permission errors surface exactly as in production.
import { putAndRegister } from "../../src/lib/db/objects.ts";
import type { Db, DbError } from "../../src/lib/db/types.ts";
import type { ObjectKind, ObjectStore } from "../../src/lib/storage/object-store.ts";

const IDENT = /^[a-z_][a-z0-9_]*$/;
const ident = (name: string) => {
  if (!IDENT.test(name)) throw new Error(`bad identifier ${name}`);
  return `"${name}"`;
};

type Result<T> = { data: T | null; error: DbError | null };
type Filter = [column: string, op: string, value: unknown];

class Query<T = Record<string, unknown>> implements PromiseLike<Result<T[]>> {
  private filters: Filter[] = [];
  private orders: string[] = [];
  private max?: number;
  private returning: string | null = null;
  private db: Db;
  private schema: string;
  private table: string;
  private action: "select" | "insert" | "update" | "delete";
  private columns: string;
  private values: Record<string, unknown> | Record<string, unknown>[];
  constructor(
    db: Db, schema: string, table: string, action: "select" | "insert" | "update" | "delete",
    columns = "*", values: Record<string, unknown> | Record<string, unknown>[] = {},
  ) {
    this.db = db; this.schema = schema; this.table = table; this.action = action;
    this.columns = columns; this.values = values;
  }
  eq(column: string, value: unknown) { this.filters.push([column, "=", value]); return this; }
  neq(column: string, value: unknown) { this.filters.push([column, "<>", value]); return this; }
  gte(column: string, value: unknown) { this.filters.push([column, ">=", value]); return this; }
  lt(column: string, value: unknown) { this.filters.push([column, "<", value]); return this; }
  in(column: string, value: unknown[]) { this.filters.push([column, "in", value]); return this; }
  is(column: string, value: null) { this.filters.push([column, value === null ? "is null" : "=", value]); return this; }
  order(column: string, { ascending = true } = {}) { this.orders.push(`${ident(column)} ${ascending ? "asc" : "desc"}`); return this; }
  limit(count: number) { this.max = count; return this; }
  /** After insert/update/delete: return the affected rows. */
  select(columns = "*") { this.returning = columns; return this; }
  single() { return this.run().then((r) => one(r, true)); }
  maybeSingle() { return this.run().then((r) => one(r, false)); }
  then<A = Result<T[]>, B = never>(ok?: (value: Result<T[]>) => A | PromiseLike<A>, bad?: (reason: unknown) => B | PromiseLike<B>) {
    return this.run().then(ok, bad);
  }

  private columnList(columns: string) {
    return columns.trim() === "*" ? "*" : columns.split(",").map((c) => ident(c.trim())).join(", ");
  }
  private async run(): Promise<Result<T[]>> {
    const params: unknown[] = [];
    const bind = (value: unknown) => (params.push(value), `$${params.length}`);
    const target = `${ident(this.schema)}.${ident(this.table)}`;
    let text: string;
    if (this.action === "insert") {
      const rows = Array.isArray(this.values) ? this.values : [this.values];
      const names = Object.keys(rows[0]);
      text = `insert into ${target} (${names.map(ident).join(", ")}) values ${rows.map((row) =>
        `(${names.map((name) => bind(row[name])).join(", ")})`).join(", ")}`;
    } else if (this.action === "update") {
      const entries = Object.entries(this.values as Record<string, unknown>);
      text = `update ${target} set ${entries.map(([name, value]) => `${ident(name)} = ${bind(value)}`).join(", ")}`;
    } else if (this.action === "delete") {
      text = `delete from ${target}`;
    } else {
      text = `select ${this.columnList(this.columns)} from ${target}`;
    }
    const where = this.filters.map(([column, op, value]) =>
      op === "in" ? `${ident(column)} = any(${bind(value)})` : op === "is null" ? `${ident(column)} is null`
        : `${ident(column)} ${op} ${bind(value)}`);
    if (where.length) text += ` where ${where.join(" and ")}`;
    if (this.action === "select") {
      if (this.orders.length) text += ` order by ${this.orders.join(", ")}`;
      if (this.max !== undefined) text += ` limit ${Number(this.max)}`;
    } else if (this.returning) {
      text += ` returning ${this.columnList(this.returning)}`;
    }
    const result = await this.db.query<T>(text, params);
    return this.action !== "select" && !this.returning ? { data: null, error: result.error } : result;
  }
}

function one<T>(result: Result<T[]>, required: boolean): Result<T> {
  if (result.error) return { data: null, error: result.error };
  const rows = result.data ?? [];
  if (rows.length === 1) return { data: rows[0], error: null };
  if (rows.length === 0 && !required) return { data: null, error: null };
  return { data: null, error: { code: "PGRST116", message: `Expected one row, got ${rows.length}` } };
}

type Registered = { id: string; name: string; kind: ObjectKind; size: number };

/**
 * client.storage.from("media"): the old Storage calls expressed against the registry and the file store,
 * under the actor's own role. There is no signed URL or direct download API in the product any more, so
 * createSignedUrl always fails; download shows what the actor's policies let it read.
 */
function bucket(db: Db, store: ObjectStore) {
  const fail = (message: string): { data: null; error: DbError } => ({ data: null, error: { message } });
  const find = async (path: string): Promise<Registered | null> => {
    // A rendition's reserved path always has this shape (see reserve_media_rendition); everything else is an original.
    const found = await db.query<Omit<Registered, "kind">>(
      `select o.id::text as id, o.name, (o.metadata->>'size')::int as size
         from storage.objects o where o.bucket_id = 'media' and o.name = $1`, [path], { operation: "object.get_authenticated" });
    const row = found.data?.[0];
    return row ? { ...row, kind: /\/rendition-/.test(row.name) ? "rendition" as const : "original" as const } : null;

  };
  return {
    async upload(path: string, body: Buffer | Uint8Array | Blob, options: { contentType?: string; upsert?: boolean } = {}) {
      if (options.upsert) return fail("upsert is not supported");
      const bytes = body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : new Uint8Array(body);
      const owner = path.split("/")[0];
      const isRendition = /\/rendition-/.test(path);
      const stored = await putAndRegister({
        store, db, kind: isRendition ? "rendition" : "original", path, owner, contentType: options.contentType ?? "application/octet-stream",
        body: new Blob([bytes]).stream(), maxBytes: 150_000_000, expectedSize: bytes.length,
      });
      if (!stored.ok) return fail(stored.reason === "exists" ? "The resource already exists" : (stored.error?.message ?? "Upload refused"));
      return { data: { id: stored.id, path }, error: null };
    },
    async download(path: string) {
      const row = await find(path);
      if (!row) return fail("Object not found");
      const bytes = await store.readAll(row.kind, row.id, { size: row.size }, AbortSignal.timeout(10_000), { quarantined: true });
      if (!bytes) return fail("Object not found");
      return { data: new Blob([new Uint8Array(bytes)]), error: null };
    },
    async remove(paths: string[]) {
      const removed: { name: string }[] = [];
      for (const path of paths) {
        const row = await find(path);
        const gone = await db.query("delete from storage.objects where bucket_id = 'media' and name = $1 returning id", [path], { operation: "object.delete" });
        if (gone.error) return fail(gone.error.message);
        if (gone.data?.length && row) {
          await store.remove(row.kind, row.id);
          removed.push({ name: path });
        }
      }
      return { data: removed, error: null };
    },
    async list(folder: string, options: { limit?: number; search?: string } = {}) {
      const found = await db.query<{ name: string }>(
        `select substr(name, length($1) + 2) as name from storage.objects
          where bucket_id = 'media' and name like $1 || '/%' and ($2::text is null or name like '%' || $2 || '%') limit $3`,
        [folder, options.search ?? null, options.limit ?? 100], { operation: "object.list" });
      return { data: found.data ?? [], error: found.error };
    },
    async createSignedUrl(_path: string, _seconds: number) {
      return fail("Signed URLs do not exist");
    },
    async move(_from: string, _to: string) {
      return fail("Moving objects is not available to clients");
    },
  };
}

export function compat(db: Db, store?: ObjectStore) {
  const tables = (schema: string) => ({
    from: (table: string) => ({
      select: (columns = "*") => new Query(db, schema, table, "select", columns),
      insert: (values: Record<string, unknown> | Record<string, unknown>[]) => new Query(db, schema, table, "insert", "*", values),
      update: (values: Record<string, unknown>) => new Query(db, schema, table, "update", "*", values),
      delete: () => new Query(db, schema, table, "delete"),
    }),
  });
  return {
    ...tables("public"), schema: tables, rpc: db.rpc.bind(db), db,
    storage: { from: (_name: "media") => bucket(db, store as ObjectStore) },
  };
}
