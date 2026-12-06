import { buildConfig } from "../src/lib/better-auth/config.ts";
import { hostedRuntime } from "../src/lib/runtime-policy.ts";
import { installAuthSchema } from "./lib/install-auth-schema.mts";

if (process.argv.length !== 3 || process.argv[2] !== "--apply" || !hostedRuntime()) {
  throw new Error("Set BEACHHERO_DEPLOYMENT=hosted and pass --apply to prepare the configured identity database");
}

const config = buildConfig();
try {
  await installAuthSchema(config);
  // Prepare the public key before the provider initially discovers the issuer.
  // This doesn't register the project, create an account or request mail.
  await config.auth.api.getJwks();
  console.log("Prepared the hosted identity tables and issuer key");
} catch {
  console.error("Identity preparation failed. Check the restricted database role, schema and TLS trust.");
  process.exitCode = 1;
} finally {
  await config.pool.end();
}
