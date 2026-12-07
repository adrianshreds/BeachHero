import { types, Pool, type PoolConfig } from "pg";
import { databaseOptions } from "../runtime-policy.ts";

// Values look like the JSON that the previous Data API produced, so code and
// tests written against it keep working: ISO timestamps with a numeric offset,
// dates as text, bigints as numbers while they are safe.
const parsers = {
  getTypeParser(oid: number, format?: "text" | "binary") {
    switch (oid) {
      case 1184: // timestamptz
        return (value: string) => value.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
      case 1114: // timestamp
        return (value: string) => value.replace(" ", "T");
      case 1082: // date
        return (value: string) => value;
      case 20: // int8
        return (value: string) => (Number.isSafeInteger(Number(value)) ? Number(value) : value);
      default:
        return types.getTypeParser(oid, format as "text");
    }
  },
};

export function createAppPool(url: string, overrides: PoolConfig = {}) {
  return new Pool({
    ...databaseOptions(url, "bh_app"),
    max: 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    // Everything the application reads or writes happens in UTC and within bounded time.
    options: "-c timezone=UTC -c statement_timeout=20000 -c idle_in_transaction_session_timeout=30000 -c lock_timeout=10000",
    types: parsers,
    ...overrides,
  });
}

let shared: Pool | undefined;

/** The process-wide pool of the application's data login (BEACHHERO_DB_URL). */
export function appPool(): Pool {
  if (!shared) {
    const url = process.env.BEACHHERO_DB_URL;
    if (!url) throw new Error("BEACHHERO_DB_URL is required");
    shared = createAppPool(url);
    shared.on("error", () => {
      // An idle connection that the server closed: the pool replaces it.
    });
  }
  return shared;
}

export async function closeAppPool() {
  const pool = shared;
  shared = undefined;
  await pool?.end();
}
