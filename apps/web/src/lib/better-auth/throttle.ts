import "server-only";
import { headers } from "next/headers";
import { ingressClient } from "../runtime-policy";
import { betterAuthRuntime, proofSignature } from "./config";
import { takeDatabaseAuthBudget, type AuthAttempt } from "./auth-budget";

export async function takeAuthBudget(kind: AuthAttempt, email: string, options: { resend?: boolean } = {}): Promise<boolean> {
  const address = ingressClient(await headers());
  if (!address) return false;
  const { pool } = betterAuthRuntime();
  const client = proofSignature("auth-budget-client", address);
  return takeDatabaseAuthBudget(pool, kind, proofSignature("auth-budget", email), client, undefined, options);
}
