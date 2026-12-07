import "server-only";
import { cookies } from "next/headers";
import { betterAuthRuntime, proofSignature, settingsGrantSeconds } from "./config";

export const SETTINGS_PROOF_COOKIE = "bh-settings-proof";

export async function issueSettingsProof(subject: string, sessionToken: string) {
  const id = proofSignature("settings-proof", subject, sessionToken);
  const { pool } = betterAuthRuntime();
  await pool.query(
    `with expired as (delete from settings_proof where expires_at <= now())
     insert into settings_proof (id, expires_at) values ($1, now() + $2 * interval '1 second')`,
    [id, settingsGrantSeconds],
  );
  return id;
}

export async function checkSettingsProof(subject: string, sessionToken: string, consume: boolean) {
  const id = proofSignature("settings-proof", subject, sessionToken);
  if ((await cookies()).get(SETTINGS_PROOF_COOKIE)?.value !== id) return false;
  const { pool } = betterAuthRuntime();
  const condition = "id = $1 and expires_at > now()";
  const query = consume ? `delete from settings_proof where ${condition} returning id`
    : `select id from settings_proof where ${condition}`;
  return (await pool.query(query, [id])).rowCount === 1;
}
