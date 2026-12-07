import { spawnSync } from "node:child_process";
import { fixtureDatabaseUrl } from "./integration-url-policy.mts";

// Connect directly to the local database for fixture setup. Keep the
// application and service-role clients on their normal grants throughout.
export function createFixtureSql(connection: string) {
  const url = fixtureDatabaseUrl(connection);
  const env = {
    PATH: process.env.PATH,
    PGHOST: url.hostname.toLowerCase() === "localhost" ? "127.0.0.1" : url.hostname.replace(/^\[|\]$/g, ""),
    PGPORT: url.port,
    PGDATABASE: url.pathname.slice(1),
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGCLIENTENCODING: "UTF8",
  };
  return (sql: string, values: Record<string, string>): string => {
    const variables = Object.entries(values).map(([name, value]) => `--set=${name}=${value}`);
    const result = spawnSync(
      "psql",
      ["--no-psqlrc", "--no-password", "--quiet", "--no-align", "--tuples-only", "--set=ON_ERROR_STOP=1", ...variables],
      { input: sql, encoding: "utf8", env, timeout: 10_000 },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Local fixture SQL failed: ${result.stderr.trim()}`);
    return result.stdout.trim();
  };
}
