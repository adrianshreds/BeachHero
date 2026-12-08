// A disposable plain PostgreSQL (Docker, loopback only, data in RAM) for tests.
// Synthetic data only. The container is removed on stop() and on process exit.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import pg from "pg";
import { migrate } from "../db-migrate.mts";

const IMAGE = process.env.BEACHHERO_TEST_POSTGRES_IMAGE ?? "postgres:17";

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

function docker(args: string[]) {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`docker ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

export type PostgresFixture = {
  /** Superuser URL (migrations, fixtures). */
  adminUrl: string;
  /** Builds a URL for another login on the same database. */
  urlFor(user: string, password: string): string;
  port: number;
  stop(): void;
};

/** `migrations`: true applies every migration, false none, a directory path (with a trailing slash) only its files. */
export async function startPostgres({ migrations = true as boolean | string, database = "beachhero" } = {}): Promise<PostgresFixture> {
  const port = await freePort();
  const password = randomBytes(18).toString("base64url");
  const name = `bhpg-${randomBytes(4).toString("hex")}`;
  docker(["run", "-d", "--rm", "--name", name, "--label", "beachhero.test=postgres",
    "-p", `127.0.0.1:${port}:5432`, "-e", `POSTGRES_PASSWORD=${password}`, "-e", `POSTGRES_DB=${database}`,
    "--tmpfs", "/var/lib/postgresql/data", IMAGE,
    "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off", "-c", "max_connections=200"]);
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  };
  process.once("exit", stop);
  const adminUrl = `postgresql://postgres:${password}@127.0.0.1:${port}/${database}`;
  try {
    for (let attempt = 0; ; attempt++) {
      const client = new pg.Client({ connectionString: adminUrl });
      try {
        await client.connect();
        await client.query("select 1");
        await client.end();
        break;
      } catch (error) {
        await client.end().catch(() => {});
        if (attempt > 60) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    if (migrations) await migrate(adminUrl, typeof migrations === "string" ? { directory: migrations } : {});
  } catch (error) {
    stop();
    throw error;
  }
  return {
    adminUrl, port, stop,
    urlFor: (user, secret) => `postgresql://${user}:${encodeURIComponent(secret)}@127.0.0.1:${port}/${database}`,
  };
}
