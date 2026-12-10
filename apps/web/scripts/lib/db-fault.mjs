// Preloaded only in the app process of a disposable browser-test stack (never in a real deployment:
// BEACHHERO_TEST_* settings are refused on hosted). A test switches a fault on by writing JSON to a
// private file; nothing in the app knows about this, no grant or policy is touched, and the real
// database still authorizes every statement that runs. It records what happened in `<file>.log`.
//
// Faults (all optional, read afresh on every statement):
//   { weekly: true }                       the homepage weekly-clips read fails
//   { highlightBeach: "<id>" }             the Shaka highlight read for that beach fails
//   { activity: true }                     the beach totals read (`beach_activity`) fails
//   { myCheckIn: true }                    the signed-in person's own check-in read fails
//   { landingCancel: { phase, id } }       a landing clip read stays pending until the visitor leaves:
//                                          phase "lookup" holds the delivery lookup for media <id> in the
//                                          database (the app must cancel the statement), phase "storage"
//                                          holds the file read of the public copy until its stream closes
//   { accountId, mediaId, failReads }      Shaka reads/writes of that media by that account are recorded;
//                                          reads also fail when failReads is true
//   { accountCheck: true }                 the next check for an active BeachHero account behind a sign-in
//                                          fails, once (the fault then switches itself off, so the page
//                                          rendered after it works)
//   { sessionDelete: true }                deleting a session by its token fails
import { createRequire } from "node:module";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const fixture = new URL(import.meta.url).searchParams.get("fixture");
if (!fixture) throw new Error("The test fault preload needs a private fixture path");
const require = createRequire(import.meta.url);

const scope = () => {
  try { return JSON.parse(readFileSync(fixture, "utf8")); } catch { return null; }
};
const record = (line) => appendFileSync(`${fixture}.log`, `${line}\n`, { mode: 0o600 });
const fail = (message) => Object.assign(new Error(message), { code: "XX000" });
const calls = (text, name) => typeof text === "string" && text.includes(`public."${name}"(`);

const pg = require("pg");
const actors = new WeakMap();
const original = pg.Client.prototype.query;

pg.Client.prototype.query = function patched(config, values, ...rest) {
  const text = typeof config === "string" ? config : config?.text;
  const plain = typeof config === "string" && typeof values !== "function" && rest.length === 0;
  const faults = plain ? scope() : null;
  if (plain && typeof text === "string" && text.includes("request.jwt.claims") && Array.isArray(values)) {
    try { actors.set(this, JSON.parse(values[0])); } catch { /* not a claims statement */ }
  }
  // Sign-in statements go through pg's Pool (callback style), so these two are matched on the text alone.
  const signIn = typeof text === "string" && (text.includes("active_better_auth_account(") || text.includes("delete from session where token"));
  const signInFaults = signIn ? scope() : null;
  const signInFault = signInFaults?.accountCheck && text.includes("active_better_auth_account(") ? "account-check"
    : signInFaults?.sessionDelete && text.includes("delete from session where token") ? "session-delete" : null;
  if (signInFault) {
    record(signInFault);
    if (signInFault === "account-check") {
      const remaining = { ...signInFaults };
      delete remaining.accountCheck;
      writeFileSync(fixture, JSON.stringify(remaining), { mode: 0o600 });
    }
    const error = fail(`Synthetic ${signInFault} failure`);
    const callback = [values, ...rest].find((item) => typeof item === "function");
    if (callback) { process.nextTick(() => callback(error)); return undefined; }
    return Promise.reject(error);
  }
  if (faults) {
    if (faults.weekly && calls(text, "landing_weekly_clips")) return Promise.reject(fail("Synthetic landing weekly read failure"));
    if (faults.highlightBeach && calls(text, "beach_shaka_highlight") && values?.[0] === faults.highlightBeach) {
      record("highlight");
      return Promise.reject(fail("Synthetic Shaka highlight failure"));
    }
    if (faults.activity && calls(text, "beach_activity")) {
      record("activity");
      return Promise.reject(fail("Synthetic beach activity failure"));
    }
    if (faults.myCheckIn && calls(text, "my_beach_check_in")) {
      record("my-check-in");
      return Promise.reject(fail("Synthetic own check-in failure"));
    }
    const held = faults.landingCancel;
    if (held?.phase === "lookup" && calls(text, "media_delivery_target") && values?.[0] === held.id) {
      record("landing-lookup-started");
      return original.call(this, "select pg_sleep(30)").then(
        (result) => result,
        (error) => {
          // The app cancelled the statement or dropped the connection: either ends a 30 second sleep early.
          if (error?.code === "57014" || /terminated|ended|closed/i.test(String(error?.message))) record("landing-lookup-aborted");
          throw error;
        });
    }
    const read = calls(text, "capture_shakas");
    if (faults.mediaId && (read || calls(text, "set_capture_shaka")) && values?.[0] === faults.mediaId &&
        actors.get(this)?.role === "authenticated" && actors.get(this)?.sub === faults.accountId) {
      record(read ? "read" : "write");
      if (read && faults.failReads) return Promise.reject(fail("Synthetic Shaka read failure"));
    }
  }
  return original.call(this, config, values, ...rest);
};

// A held storage read: the public copy is opened but never yields a byte until its stream is closed.
const fsPromises = require("node:fs/promises");
const realOpen = fsPromises.open;
fsPromises.open = async function open(path, ...args) {
  const handle = await realOpen.call(this, path, ...args);
  const held = scope()?.landingCancel;
  if (held?.phase !== "storage" || typeof path !== "string" || !path.includes("/renditions/")) return handle;
  const { Readable } = require("node:stream");
  const makeStream = handle.createReadStream;
  handle.createReadStream = function createReadStream(options) {
    record("landing-storage-started");
    const stream = new Readable({ read() {}, highWaterMark: options?.highWaterMark });
    stream.once("close", () => { record("landing-storage-aborted"); void handle.close().catch(() => {}); });
    void makeStream; // the real read never starts
    return stream;
  };
  return handle;
};
