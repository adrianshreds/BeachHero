// Creates (or brings up to date) the sign-in tables in the `better_auth` schema: Better Auth's own
// tables plus BeachHero's three small helper tables and the grants the private deletion functions need.
// provision-roles.sql only creates the empty schema, so a new server runs this once after the
// migrations (runbook: migrate.sh). Safe to repeat: it only adds what is missing.
//
// Needs BEACHHERO_AUTH_DB_URL (the bh_better_auth_app login, which owns the schema), APP_ORIGIN and
// BETTER_AUTH_SECRET. It sends no mail and creates no account, and it needs no mail, media or ingress settings.
import { buildConfig } from "../src/lib/better-auth/config.ts";
import { installAuthSchema } from "./lib/install-auth-schema.mts";

const config = buildConfig({ schemaOnly: true });
try {
  await installAuthSchema(config);
  console.log("Sign-in tables are in place");
} catch {
  console.error("Preparing the sign-in tables failed. Check BEACHHERO_AUTH_DB_URL (bh_better_auth_app), the better_auth schema and that the migrations ran first.");
  process.exitCode = 1;
} finally {
  await config.pool.end();
}
