// What the Playwright suites share: one disposable plain-PostgreSQL stack, the production build of the
// app on a loopback port, a local inbox for the app's fixture mail mode, and helpers that make
// synthetic accounts, drafts and published media through the same routes and workers the app uses.
// Synthetic data only. Everything is removed by stop().
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";
import { storagePathFor } from "../../src/lib/media/rules.ts";
import { prepareStoredMedia } from "../../src/lib/media/publication-worker.ts";
import { deleteAccountAndMedia } from "./account-cleanup.mts";
import { startPlainInbox, type Inbox } from "./plain-inbox.mts";
import { startApp, startStack, type Stack } from "./stack.mts";

export type Account = Awaited<ReturnType<Stack["signIn"]>>;
export type BrowserStack = Awaited<ReturnType<typeof startBrowserStack>>;

export type DraftOptions = {
  beach?: string; capturedOn?: string; kind?: "photo" | "clip"; caption?: string | null; bytes?: Buffer; contentType?: string;
};

const fixtureBytes = (kind: "photo" | "clip") =>
  readFileSync(new URL(`../fixtures/synthetic-${kind}.${kind === "photo" ? "jpg" : "mp4"}`, import.meta.url));

/** `migrations`: as for startStack, a directory (trailing slash) of an older release's migrations. */
export async function startBrowserStack({ extraEnv = {} as Record<string, string>, migrations = undefined as string | undefined } = {}) {
  const inbox: Inbox = await startPlainInbox();
  process.env.BEACHHERO_TEST_SMTP_PORT = String(inbox.port);
  const stack = await startStack({ migrations });
  // The app process loads a fault preload that a test steers through one private file; see db-fault.mjs.
  const faultDir = mkdtempSync(join(tmpdir(), "bh-fault-"));
  const faultPath = join(faultDir, "faults.json");
  writeFileSync(faultPath, "null", { mode: 0o600 });
  const preload = new URL("./db-fault.mjs", import.meta.url);
  preload.searchParams.set("fixture", faultPath);
  const app = await startApp(stack, { extraEnv: { NODE_OPTIONS: `--import=${preload.href}`, NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: "synthetic-maps-test-key", BEACHHERO_AUTH_CLIENT_DAY_LIMIT: "100000", ...extraEnv } });
  process.env.BEACHHERO_TEST_SHAKA_FAULT = faultPath;
  // The suites read the app address the way the launcher used to hand it over.
  process.env.APP_URL = app.origin;
  const accounts: Account[] = [];

  const headers = (account: Account) => ({ cookie: account.cookie, origin: app.origin });
  const scoped = (id: string, scope?: Record<string, string>) => stack.db.account(id, scope);

  const fixture = {
    stack, app, inbox, origin: app.origin, faultPath, sql: stack.sql, operator: stack.operator, store: stack.store,

    /** A synthetic account with a real session, removed (with its files) by stop(). */
    async account(label: string, options: { moderator?: boolean } = {}) {
      const account = await stack.signIn(label, options);
      accounts.push(account);
      return account;
    },

    /** The account's own database actor: `.query(sql, params)` and `.rpc(fn, args)` under its policies. */
    as: (account: Account | string) => scoped(typeof account === "string" ? account : account.id),

    /** A draft row owned by `account`, with its bytes uploaded through the app's own upload route. */
    async draft(account: Account, options: DraftOptions = {}) {
      const kind = options.kind ?? "photo";
      const ext = kind === "photo" ? "jpg" : "mp4";
      const contentType = options.contentType ?? (kind === "photo" ? "image/jpeg" : "video/mp4");
      const bytes = options.bytes ?? fixtureBytes(kind);
      const id = randomUUID();
      const path = storagePathFor(account.id, id, ext);
      const made = await scoped(account.id).query(
        `insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path, caption)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [id, options.beach ?? "pavones", options.capturedOn ?? "2025-12-04", kind, contentType, path, options.caption ?? null]);
      assert.equal(made.error, null, made.error?.message);
      const uploaded = await fetch(`${app.origin}/api/upload/${id}`, {
        method: "PUT", redirect: "manual", headers: { ...headers(account), "content-type": contentType, "content-length": String(bytes.length) },
        body: new Uint8Array(bytes),
      });
      assert.equal(uploaded.status, 204, `The synthetic upload was refused (${uploaded.status})`);
      return { id, path, bytes, contentType, kind };
    },

    /** Prepares the public copy the way the server does, then publishes. */
    async publish(account: Account, id: string) {
      const result = await prepareStoredMedia(stack.operatorAuthPool, account.id, id, false, {
        store: stack.store, scoped: (owner, scope) => stack.db.account(owner, scope),
      });
      assert.ok(result === "published" || result === "already_published", `Publication did not finish (${result})`);
      const done = await scoped(account.id).rpc("publish_media", { p_media_id: id });
      assert.equal(done.error, null, done.error?.message);
      return result;
    },

    /** A draft that has been published, with its public copy. */
    async published(account: Account, options: DraftOptions = {}) {
      const draft = await fixture.draft(account, options);
      await fixture.publish(account, draft.id);
      return draft;
    },

    /** Removes an account and everything it uploaded (idempotent). */
    cleanup: (account: Account | string) => deleteAccountAndMedia(stack.operator, stack.store, typeof account === "string" ? account : account.id),

    /** The session cookies of `account` in the form Playwright wants. */
    cookies(account: Account) {
      return account.cookie.split(/;\s*/).filter(Boolean).map((pair) => {
        const at = pair.indexOf("=");
        return { name: pair.slice(0, at), value: pair.slice(at + 1), url: app.origin };
      });
    },
    async signedInContext(browser: Browser, account: Account, options: Parameters<Browser["newContext"]>[0] = {}): Promise<BrowserContext> {
      const context = await browser.newContext(options);
      await context.addCookies(fixture.cookies(account));
      return context;
    },
    async signedInPage(browser: Browser, account: Account, options: Parameters<Browser["newContext"]>[0] = {}): Promise<Page> {
      return (await fixture.signedInContext(browser, account, options)).newPage();
    },

    async stop() {
      // Cleaning up first keeps the registry and the disk in step; the stack removal below is the backstop.
      for (const account of accounts.splice(0)) await deleteAccountAndMedia(stack.operator, stack.store, account.id).catch(() => undefined);
      await app.stop();
      await stack.stop();
      await inbox.close();
      rmSync(faultDir, { recursive: true, force: true });
    },
  };
  return fixture;
}
