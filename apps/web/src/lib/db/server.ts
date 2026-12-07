import "server-only";
import { cache } from "react";
import { currentAccount } from "../better-auth/viewer";
import { createDb } from "./client";
import { appPool } from "./pool";
import type { Db, ObjectScope } from "./types";

/** The database as the current visitor: their account when signed in, otherwise a guest. */
export const createClient = cache(async (): Promise<Db> => {
  const account = await currentAccount();
  return createDb(appPool(), account ? { role: "authenticated", account: account.id } : { role: "anon" });
});

export const guestDb = (): Db => createDb(appPool(), { role: "anon" });

/** Server-only reader of published renditions (never an original, never an owner). */
export const publishedReaderDb = (): Db => createDb(appPool(), { role: "reader" });

/** One account's authority limited to the exact object path of one operation. */
export const scopedAccountDb = (account: string, scope: ObjectScope): Db =>
  createDb(appPool(), { role: "authenticated", account, scope });
