import "server-only";
import { betterAuthRuntime, proofSignature } from "./config";
import { takeDatabaseAuthBudget, type AuthAttempt } from "./auth-budget";

export async function takeAuthBudget(kind: AuthAttempt, email: string): Promise<boolean> {
  const { pool } = betterAuthRuntime();
  // This preview has a direct loopback-only listener. Its local callers share
  // one allowance. No request header can select a different client.
  const client = proofSignature("auth-budget-client", "loopback");
  return takeDatabaseAuthBudget(pool, kind, proofSignature("auth-budget", email), client);
}
