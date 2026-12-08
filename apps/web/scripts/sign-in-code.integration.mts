// The sign-in code against a real database and the real Better Auth configuration: issuing, the five tries,
// single use, replacement, purpose binding, expiry and purging, and the limits on resending. The code, the email
// and the link are the real ones (a local inbox receives them); nothing is sent anywhere.
// Redemption into a session, the browser binding and the pages are covered by sign-in-code.browser.mts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { authReturnPath, MAX_RETURN_PATH_LENGTH } from "../src/lib/auth-links.ts";
import { startPlainInbox, type Inbox } from "./lib/plain-inbox.mts";
import { startStack, type Stack } from "./lib/stack.mts";

type Config = ReturnType<typeof import("../src/lib/better-auth/config.ts")["buildConfig"]>;
type Core = typeof import("../src/lib/better-auth/sign-in-code-core.ts");
type Store = typeof import("../src/lib/better-auth/sign-in-code-store.ts");
type Budget = typeof import("../src/lib/better-auth/auth-budget.ts");

let stack: Stack;
let inbox: Inbox;
let config: Config;
let core: Core;
let store: Store;
let budget: Budget;
let secret: string;

before(async () => {
  inbox = await startPlainInbox();
  process.env.BEACHHERO_TEST_SMTP_PORT = String(inbox.port);
  stack = await startStack();
  const { buildConfig } = await import("../src/lib/better-auth/config.ts");
  config = buildConfig();
  core = await import("../src/lib/better-auth/sign-in-code-core.ts");
  store = await import("../src/lib/better-auth/sign-in-code-store.ts");
  budget = await import("../src/lib/better-auth/auth-budget.ts");
  secret = process.env.BETTER_AUTH_SECRET!;
});
after(async () => {
  await config?.pool.end();
  await stack?.stop();
  await inbox?.close();
});

const codeStore = (counted?: { rows: number }) => ({
  secret,
  pool: counted ? { query: async (text: string, values?: unknown[]) => {
    const result = await config.pool.query(text, values);
    // Misses that reached the comparison (a right code is compared in the same statement, but is no miss).
    if (/^\s*update sign_in_code/i.test(text)) counted.rows += result.rows.filter((row) => row.matched !== true).length;
    return result;
  } } as typeof config.pool : config.pool,
});
const rowCount = async () => Number((await stack.operator.query("select count(*) n from better_auth.sign_in_code")).rows[0].n);
const verificationCount = async (token: string) => Number((await stack.operator.query(
  "select count(*) n from better_auth.verification where identifier = $1", [core.magicLinkIdentifier(token)])).rows[0].n);

/** Asks for a code the way the sign-in page does, through the real configuration, and reads the email that comes. */
async function request(email: string, { cookieKey = randomUUID(), purpose, browser = Buffer.from(JSON.stringify([randomUUID(), email])).toString("base64url"), next }:
  { cookieKey?: string; purpose?: string; browser?: string; next?: string } = {}) {
  const before = inbox.to(email).length;
  await config.auth.api.signInMagicLink({
    headers: new Headers(),
    body: { email, metadata: { browser, locale: "en", cookieKey, settingsSubject: purpose, ...(next === undefined ? {} : { next }) } },
  });
  const message = await inbox.waitFor(email, before);
  const code = message.text.match(/^[A-HJKMNP-Z2-9]{8}$/m)?.[0];
  const link = new URL(message.text.match(/https?:\/\/\S+\/auth\/callback\?\S+/)![0]);
  assert.ok(code, "the email carries a code");
  return { email, cookieKey, browser, code, token: link.searchParams.get("token")!, message, purpose: purpose ?? "sign-in" };
}
const wrongCode = (not: string) => (not === "AAAAAAAA" ? "BBBBBBBB" : "AAAAAAAA");

test("a request stores its code before the email, keeps nothing readable, and the email carries the same code", async () => {
  const email = `issue-${randomUUID().slice(0, 8)}@example.test`;
  const before = await rowCount();
  const sent = await request(email);
  assert.equal(await rowCount(), before + 1);
  assert.match(sent.code, /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{8}$/);
  assert.ok(sent.message.html.includes(sent.code), "the same code is in the HTML part");
  assert.doesNotMatch(sent.message.subject, new RegExp(sent.code), "no code in the subject");
  // Nothing in the table can be read back as a code, a token or an address.
  const { rows } = await stack.operator.query("select * from better_auth.sign_in_code where id = (select id from better_auth.sign_in_code order by created_at desc limit 1)");
  const dump = JSON.stringify(rows);
  for (const secretValue of [sent.code, sent.token, email, sent.cookieKey, sent.browser]) {
    assert.equal(dump.includes(secretValue), false, "no readable secret in the row");
  }
  assert.equal(rows[0].attempts, 0);
  const lifetime = new Date(rows[0].expires_at).getTime() - new Date(rows[0].created_at).getTime();
  assert.ok(Math.abs(lifetime - 300_000) < 2_000, "five minutes, the same as the link");
  const verification = await stack.operator.query(`select extract(epoch from "expiresAt" - now()) as left from better_auth.verification where identifier = $1`,
    [core.magicLinkIdentifier(sent.token)]);
  assert.ok(Number(verification.rows[0].left) <= 300 && Number(verification.rows[0].left) > 290, "the link's own lifetime is five minutes too");
});

test("the right code works once, for its own browser only, and then the link behind it is spent too", async () => {
  const sent = await request(`once-${randomUUID().slice(0, 8)}@example.test`);
  assert.deepEqual(await store.tryCode(codeStore(), randomUUID(), sent.code, "sign-in"), { status: "failed" }, "another browser's key");
  assert.deepEqual(await store.tryCode(codeStore(), sent.cookieKey, sent.code, "sign-in"), { status: "ok", token: sent.token, email: sent.email });
  assert.deepEqual(await store.tryCode(codeStore(), sent.cookieKey, sent.code, "sign-in"), { status: "failed" }, "single use");
  assert.equal(await store.takeLink(codeStore(), sent.browser, sent.token, "sign-in"), null, "the emailed button shares the row");
  // The token itself is Better Auth's: taking the row does not redeem it. Only the shared redemption does.
  assert.equal(await verificationCount(sent.token), 1);
});

test("twenty parallel submissions of the right code give exactly one success", async () => {
  const sent = await request(`race-${randomUUID().slice(0, 8)}@example.test`);
  const results = await Promise.all(Array.from({ length: 20 }, () => store.tryCode(codeStore(), sent.cookieKey, sent.code, "sign-in")));
  assert.equal(results.filter((result) => result.status === "ok").length, 1);
  const again = await request(`race2-${randomUUID().slice(0, 8)}@example.test`);
  const mixed = await Promise.all([
    ...Array.from({ length: 10 }, () => store.tryCode(codeStore(), again.cookieKey, again.code, "sign-in")),
    ...Array.from({ length: 10 }, () => store.takeLink(codeStore(), again.browser, again.token, "sign-in")),
  ]);
  assert.equal(mixed.filter((result) => result !== null && (("status" in result) ? result.status === "ok" : true)).length, 1, "the code and the link together still give one");
});

test("fifty parallel guesses are put in line with the count: at most five misses reach the comparison, and the code and its link die", async () => {
  const sent = await request(`guess-${randomUUID().slice(0, 8)}@example.test`);
  const counted = { rows: 0 };
  const guesses = Array.from({ length: 50 }, (_, index) => index === 49 ? sent.code : core.generateCode());
  const results = await Promise.all(guesses.map((guess) => store.tryCode(codeStore(counted), sent.cookieKey, guess, "sign-in")));
  assert.ok(counted.rows <= core.MAX_CODE_ATTEMPTS, `${counted.rows} wrong guesses were compared`);
  assert.ok(results.filter((result) => result.status === "ok").length <= 1);
  // The row is gone either way: used by the one right guess or killed by the fifth miss.
  const after = await store.tryCode(codeStore(), sent.cookieKey, sent.code, "sign-in");
  assert.deepEqual(after, { status: "failed" });
});

test("the fifth wrong try ends the code, its link and Better Auth's pending sign-in", async () => {
  const sent = await request(`five-${randomUUID().slice(0, 8)}@example.test`);
  for (let tries = 1; tries <= 4; tries++) {
    assert.deepEqual(await store.tryCode(codeStore(), sent.cookieKey, wrongCode(sent.code), "sign-in"), { status: "failed" });
  }
  assert.equal(await verificationCount(sent.token), 1, "still alive after four misses");
  assert.deepEqual(await store.tryCode(codeStore(), sent.cookieKey, wrongCode(sent.code), "sign-in"), { status: "failed" });
  assert.equal(await verificationCount(sent.token), 0, "the fifth miss deletes the link's own record");
  assert.deepEqual(await store.tryCode(codeStore(), sent.cookieKey, sent.code, "sign-in"), { status: "failed" }, "even the right code now");
  assert.equal(await store.takeLink(codeStore(), sent.browser, sent.token, "sign-in"), null);
  const dead = await config.auth.api.magicLinkVerify({ query: { token: sent.token }, headers: new Headers(), asResponse: true });
  assert.equal(dead.ok, false, "Better Auth refuses the token itself");
});

test("asking again from the same browser replaces the code and the link; the old ones stop working", async () => {
  const email = `again-${randomUUID().slice(0, 8)}@example.test`;
  const first = await request(email);
  const second = await request(email, { cookieKey: first.cookieKey });
  assert.notEqual(second.code, first.code);
  assert.equal(await store.takeLink(codeStore(), first.browser, first.token, "sign-in"), null, "the first button");
  assert.deepEqual(await store.tryCode(codeStore(), first.cookieKey, first.code, "sign-in"), { status: "failed" }, "the first code");
  assert.equal((await store.takeLink(codeStore(), second.browser, second.token, "sign-in"))?.email, email, "the newest button");
});

test("a code and a link are bound to what they were made for: a sign-in code is not a settings code", async () => {
  const subject = randomUUID();
  const signIn = await request(`purpose-${randomUUID().slice(0, 8)}@example.test`);
  assert.deepEqual(await store.tryCode(codeStore(), signIn.cookieKey, signIn.code, subject), { status: "failed" }, "as settings");
  const settings = await request(`purpose2-${randomUUID().slice(0, 8)}@example.test`, { purpose: subject });
  assert.equal(await store.takeLink(codeStore(), settings.browser, settings.token, "sign-in"), null, "a settings link as a sign-in link");
  assert.equal(await store.takeLink(codeStore(), settings.browser, settings.token, randomUUID()), null, "for someone else");
  assert.deepEqual(await store.tryCode(codeStore(), settings.cookieKey, settings.code, "sign-in"), { status: "failed" }, "a settings code as sign-in");
  // Those wrong-purpose tries were counted, and the right purpose still works while tries remain.
  assert.equal((await store.tryCode(codeStore(), settings.cookieKey, settings.code, subject)).status, "ok");
});

test("the link works only for the token held by this browser's live row", async () => {
  const sent = await request(`link-${randomUUID().slice(0, 8)}@example.test`);
  assert.equal(await store.takeLink(codeStore(), randomUUID(), sent.token, "sign-in"), null, "another browser");
  assert.equal(await store.takeLink(codeStore(), sent.browser, "x".repeat(40), "sign-in"), null, "another token");
  assert.equal((await store.takeLink(codeStore(), sent.browser, sent.token, "sign-in"))?.token, sent.token);
  assert.equal(await store.takeLink(codeStore(), sent.browser, sent.token, "sign-in"), null, "once");
});

test("an expired code cannot be used, and expired rows are purged when the next one is stored", async () => {
  const old = await request(`expired-${randomUUID().slice(0, 8)}@example.test`);
  await stack.operator.query("update better_auth.sign_in_code set expires_at = now() - interval '1 second' where id = (select id from better_auth.sign_in_code order by created_at desc limit 1)");
  assert.deepEqual(await store.tryCode(codeStore(), old.cookieKey, old.code, "sign-in"), { status: "failed" });
  assert.equal(await store.takeLink(codeStore(), old.browser, old.token, "sign-in"), null);
  const present = async () => Number((await stack.operator.query("select count(*) n from better_auth.sign_in_code where expires_at <= now()")).rows[0].n);
  assert.ok(await present() >= 1, "the expired row is still there");
  await request(`purge-${randomUUID().slice(0, 8)}@example.test`);
  assert.equal(await present(), 0, "the next request purged it");
});

test("a code that cannot be sent is taken back, so a code is never left that nobody received", async () => {
  const unreachable = await new Promise<number>((resolve) => {
    import("node:net").then(({ createServer }) => {
      const server = createServer().listen(0, "127.0.0.1", () => {
        const { port } = server.address() as { port: number };
        server.close(() => resolve(port));
      });
    });
  });
  const keep = process.env.BEACHHERO_TEST_SMTP_PORT;
  process.env.BEACHHERO_TEST_SMTP_PORT = String(unreachable);
  const { buildConfig } = await import("../src/lib/better-auth/config.ts");
  const broken = buildConfig();
  process.env.BEACHHERO_TEST_SMTP_PORT = keep;
  const before = await rowCount();
  try {
    await assert.rejects(broken.auth.api.signInMagicLink({
      headers: new Headers(),
      body: { email: `down-${randomUUID().slice(0, 8)}@example.test`, metadata: { browser: "synthetic", locale: "en", cookieKey: randomUUID() } },
    }));
    assert.equal(await rowCount(), before, "no row is left behind");

    // A resend from the same browser that cannot be sent gives back the code already received: the code and its
    // button (the browser sets the same link intent on a resend) still work, and its earlier miss still counts.
    const email = `resend-down-${randomUUID().slice(0, 8)}@example.test`;
    const first = await request(email);
    assert.deepEqual(await store.tryCode(codeStore(), first.cookieKey, wrongCode(first.code), "sign-in"), { status: "failed" });
    const { rows: [kept] } = await stack.operator.query("select id from better_auth.sign_in_code order by created_at desc limit 1");
    const row = async () => (await stack.operator.query(
      "select id, link_hash, code_hash, sealed, attempts, expires_at from better_auth.sign_in_code where id = $1", [kept.id])).rows[0];
    const earlier = await row();
    await assert.rejects(broken.auth.api.signInMagicLink({
      headers: new Headers(), body: { email, metadata: { browser: first.browser, locale: "en", cookieKey: first.cookieKey } },
    }));
    assert.deepEqual(await row(), earlier, "the earlier row is back exactly as it was");
    assert.equal(await rowCount(), before + 1);
    assert.equal((await store.takeLink(codeStore(), first.browser, first.token, "sign-in"))?.email, email, "the earlier button works");
    const again = await request(email, { cookieKey: first.cookieKey, browser: first.browser });
    await assert.rejects(broken.auth.api.signInMagicLink({
      headers: new Headers(), body: { email, metadata: { browser: again.browser, locale: "en", cookieKey: again.cookieKey } },
    }));
    assert.deepEqual(await store.tryCode(codeStore(), again.cookieKey, again.code, "sign-in"), { status: "ok", token: again.token, email },
      "and so does the earlier code");

    // Wrong tries racing a failing resend are never lost: whether a try lands on the earlier row before it is
    // replaced, or on the new one before it is given back, it counts toward the code that remains.
    for (let round = 0; round < 5; round++) {
      const live = await request(email, { cookieKey: first.cookieKey, browser: first.browser });
      assert.deepEqual(await store.tryCode(codeStore(), live.cookieKey, wrongCode(live.code), "sign-in"), { status: "failed" });
      const counted = { rows: 0 };
      await Promise.all([
        assert.rejects(broken.auth.api.signInMagicLink({
          headers: new Headers(), body: { email, metadata: { browser: live.browser, locale: "en", cookieKey: live.cookieKey } },
        })),
        ...Array.from({ length: 3 }, () => store.tryCode(codeStore(counted), live.cookieKey, wrongCode(live.code), "sign-in")),
      ]);
      assert.equal(counted.rows, 3);
      const { rows: [left] } = await stack.operator.query("select attempts from better_auth.sign_in_code where id = (select id from better_auth.sign_in_code order by created_at desc limit 1)");
      assert.equal(left?.attempts, 4, `round ${round}: one try before and three during the failed resend are all counted`);
      assert.equal((await store.tryCode(codeStore(), live.cookieKey, live.code, "sign-in")).status, "ok", "the code received still works");
    }
  } finally {
    await broken.pool.end();
  }
});

test("liveFor says whether this browser holds a live code for this address and purpose", async () => {
  const sent = await request(`live-${randomUUID().slice(0, 8)}@example.test`);
  assert.equal(await store.liveFor(codeStore(), sent.cookieKey, sent.email, "sign-in"), true);
  assert.equal(await store.liveFor(codeStore(), sent.cookieKey, "other@example.test", "sign-in"), false);
  assert.equal(await store.liveFor(codeStore(), sent.cookieKey, sent.email, randomUUID()), false);
  assert.equal(await store.liveFor(codeStore(), randomUUID(), sent.email, "sign-in"), false);
  await store.forgetCode(codeStore(), sent.cookieKey);
  assert.equal(await store.liveFor(codeStore(), sent.cookieKey, sent.email, "sign-in"), false);
});

test("resends have 3 per 15 minutes of their own, and every email, resend or not, counts toward 12 a day per mailbox", async () => {
  const pool = config.pool;
  const recipient = `mailbox-${randomUUID()}`;
  const start = new Date("2031-01-01T00:00:00Z");
  const at = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
  const attempt = (resend: boolean, minutes: number) =>
    budget.takeDatabaseAuthBudget(pool, "mail", recipient, randomUUID(), at(minutes), { resend });
  // First window: 3 resends, then no more resends...
  for (let index = 0; index < 3; index++) assert.equal(await attempt(true, 1), true, `resend ${index + 1}`);
  assert.equal(await attempt(true, 1), false, "a fourth resend in 15 minutes");
  // ...and they did not use the 6 fresh requests of that window.
  for (let index = 0; index < 6; index++) assert.equal(await attempt(false, 1), true, `request ${index + 1}`);
  assert.equal(await attempt(false, 1), false, "a seventh fresh request in 15 minutes");
  // 9 emails so far today. A new window allows 3 more of any kind, and then the day is used up.
  assert.equal(await attempt(true, 20), true);
  assert.equal(await attempt(false, 20), true);
  assert.equal(await attempt(false, 20), true);
  assert.equal(await attempt(false, 40), false, "12 a day, from anyone");
  assert.equal(await attempt(true, 40), false, "a resend does not get around the day either");
  // The next day starts fresh.
  assert.equal(await attempt(false, 24 * 60 + 1), true);
});

test("Reviewer's probe: one browser resending every 90 s from 40 rotating client addresses reaches one mailbox at most 12 times a day", async () => {
  const pool = config.pool;
  const recipient = `bombed-${randomUUID()}`;
  const start = new Date("2032-01-01T00:00:00Z").getTime();
  const clients = Array.from({ length: 40 }, () => randomUUID());
  for (const override of [{}, { day: 100_000 }]) {
    let sent = 0, live = false;
    for (let second = 0, index = 0; second < 86_400; second += 90, index++) {
      // After the first success the browser holds a live code, so every later try is a resend.
      if (await budget.takeDatabaseAuthBudget(pool, "mail", `${recipient}-${JSON.stringify(override)}`, clients[index % clients.length],
        new Date(start + second * 1000), { ...override, resend: live })) { sent += 1; live = true; }
    }
    assert.equal(sent, 12, `with ${JSON.stringify(override)}: ${sent} emails in a day`);
  }
});

test("liveEmail gives the address sealed in this browser's live code, so a resend after a reload knows where to go", async () => {
  const sent = await request(`reload-${randomUUID().slice(0, 8)}@example.test`);
  assert.equal(await store.liveEmail(codeStore(), sent.cookieKey, "sign-in"), sent.email);
  assert.equal(await store.liveEmail(codeStore(), sent.cookieKey, randomUUID()), null, "another purpose");
  assert.equal(await store.liveEmail(codeStore(), randomUUID(), "sign-in"), null, "another browser");
  assert.equal((await store.tryCode(codeStore(), sent.cookieKey, sent.code, "sign-in")).status, "ok");
  assert.equal(await store.liveEmail(codeStore(), sent.cookieKey, "sign-in"), null, "used up");
});

test("passwords: an account is tried six times in 15 minutes and 25 times a day", async () => {
  const pool = config.pool;
  const account = `account-${randomUUID()}`;
  const start = new Date("2030-01-01T00:00:00Z");
  const at = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
  let allowed = 0;
  // Six in one window, the seventh is refused: that is the 15-minute lock.
  for (let index = 0; index < 8; index++) {
    if (await budget.takeDatabaseAuthBudget(pool, "password", account, `client-${index}`, at(1))) allowed += 1;
  }
  assert.equal(allowed, 6);
  // New windows through the day: the daily cap is 25 in all.
  for (let window = 1; window < 8; window++) {
    for (let index = 0; index < 6; index++) {
      if (await budget.takeDatabaseAuthBudget(pool, "password", account, `client-${window}-${index}`, at(window * 16))) allowed += 1;
    }
  }
  assert.equal(allowed, 25, "the day's allowance for one account");
});

// HERO-22. The sign-in uses a code or button up only once it holds the mailbox lock (redeemSignIn calls `spend`
// inside it), so a lock that stays busy past its timeout leaves both working. The lock itself, the pages and the
// session are covered by sign-in-retry.browser.mts; here, the store's half of the bargain.
test("HERO-22: a right code is matched without being counted, and is used up only by spend, once", async () => {
  const sent = await request(`retry-${randomUUID().slice(0, 8)}@example.test`);
  for (let miss = 0; miss < 4; miss++) {
    assert.deepEqual(await store.tryCode(codeStore(), sent.cookieKey, wrongCode(sent.code), "sign-in"), { status: "failed" });
  }
  const { rows: [{ id }] } = await stack.operator.query("select id from better_auth.sign_in_code order by created_at desc limit 1");
  const attempts = async () => (await stack.operator.query("select attempts from better_auth.sign_in_code where id = $1", [id])).rows[0]?.attempts;
  assert.equal(await attempts(), 4);
  const matched = await store.matchCode(codeStore(), sent.cookieKey, sent.code, "sign-in");
  assert.equal(matched.status, "ok");
  if (matched.status !== "ok") return;
  assert.deepEqual({ token: matched.token, email: matched.email }, { token: sent.token, email: sent.email });
  assert.equal(await attempts(), 4, "the right code is not a miss");
  // The sign-in stopped before `spend` (the lock was busy): nothing is used, and nothing has to be given back.
  assert.equal(await verificationCount(sent.token), 1, "Better Auth's own link is untouched");
  assert.ok(await store.matchLink(codeStore(), sent.browser, sent.token, "sign-in"), "the button still matches");
  // The same code again matches again, and this time it is used up, once.
  const again = await store.matchCode(codeStore(), sent.cookieKey, sent.code, "sign-in");
  assert.equal(again.status, "ok");
  if (again.status !== "ok") return;
  assert.equal(await attempts(), 4);
  assert.equal(await again.spend(), true);
  assert.equal(await again.spend(), false, "once");
  assert.equal(await matched.spend(), false, "an earlier match cannot use it again");
  assert.equal(await store.takeLink(codeStore(), sent.browser, sent.token, "sign-in"), null, "its button is spent with it");
  assert.deepEqual(await store.tryCode(codeStore(), sent.cookieKey, sent.code, "sign-in"), { status: "failed" }, "and the code");
});

test("HERO-22: a right code still waiting to be used takes none of the misses another tab makes meanwhile; the fifth miss still ends it", async () => {
  // Review finding: three misses, the right code waiting (on the mailbox lock), one more miss from another tab.
  const sent = await request(`inflight-${randomUUID().slice(0, 8)}@example.test`);
  for (let miss = 0; miss < 3; miss++) await store.tryCode(codeStore(), sent.cookieKey, wrongCode(sent.code), "sign-in");
  const waiting = await store.matchCode(codeStore(), sent.cookieKey, sent.code, "sign-in");
  assert.equal(waiting.status, "ok");
  assert.deepEqual(await store.tryCode(codeStore(), sent.cookieKey, wrongCode(sent.code), "sign-in"), { status: "failed" });
  assert.equal(await verificationCount(sent.token), 1, "four misses leave the code and its link");
  assert.ok(await store.matchLink(codeStore(), sent.browser, sent.token, "sign-in"), "the button still matches");
  assert.equal(waiting.status === "ok" && await waiting.spend(), true, "the waiting right code is used once the lock is free");

  // Four misses, the right code waiting, then a fifth miss: the code, its link and the waiting match all end.
  const dead = await request(`inflight-dead-${randomUUID().slice(0, 8)}@example.test`);
  for (let miss = 0; miss < 4; miss++) await store.tryCode(codeStore(), dead.cookieKey, wrongCode(dead.code), "sign-in");
  const late = await store.matchCode(codeStore(), dead.cookieKey, dead.code, "sign-in");
  assert.equal(late.status, "ok");
  await store.tryCode(codeStore(), dead.cookieKey, wrongCode(dead.code), "sign-in");
  assert.equal(await verificationCount(dead.token), 0, "the fifth miss ends Better Auth's pending sign-in");
  assert.equal(late.status === "ok" && await late.spend(), false, "the waiting match cannot be used after the fifth miss");
  assert.deepEqual(await store.tryCode(codeStore(), dead.cookieKey, dead.code, "sign-in"), { status: "failed" });

  // Four misses and the right code, all at once: whatever the order, the right code matches and is used once.
  for (let round = 0; round < 5; round++) {
    const raced = await request(`inflight-race-${randomUUID().slice(0, 8)}@example.test`);
    const counted = { rows: 0 };
    const guesses = Array.from({ length: 5 }, (_, index) => index === round ? raced.code : wrongCode(raced.code));
    const results = await Promise.all(guesses.map((guess) => store.matchCode(codeStore(counted), raced.cookieKey, guess, "sign-in")));
    assert.equal(counted.rows, 4, `round ${round}: four misses compared`);
    const hits = results.filter((result) => result.status === "ok");
    assert.equal(hits.length, 1, `round ${round}`);
    assert.equal(hits[0].status === "ok" && await hits[0].spend(), true, `round ${round}: used once`);
  }
});

test("HERO-22: one code and its button, matched in parallel by several submissions: exactly one spend wins", async () => {
  for (let round = 0; round < 5; round++) {
    const sent = await request(`race-${randomUUID().slice(0, 8)}@example.test`);
    const codes = await Promise.all(Array.from({ length: 3 }, () => store.matchCode(codeStore(), sent.cookieKey, sent.code, "sign-in")));
    const links = await Promise.all(Array.from({ length: 3 }, () => store.matchLink(codeStore(), sent.browser, sent.token, "sign-in")));
    const spends = [...codes.map((match) => (match.status === "ok" ? match.spend() : Promise.resolve(false))),
      ...links.map((match) => match?.spend() ?? Promise.resolve(false))];
    assert.equal((await Promise.all(spends)).filter(Boolean).length, 1, `round ${round}`);
  }
});

test("HERO-22: a match made in time cannot be spent once the code has expired", async () => {
  const sent = await request(`late-${randomUUID().slice(0, 8)}@example.test`);
  const matched = await store.matchLink(codeStore(), sent.browser, sent.token, "sign-in");
  assert.ok(matched);
  await stack.operator.query("update better_auth.sign_in_code set expires_at = now() - interval '1 second' where expires_at > now() - interval '1 second' and id = (select id from better_auth.sign_in_code order by created_at desc limit 1)");
  assert.equal(await matched.spend(), false);
});

test("HERO-22: each request seals its own destination; a failed resend gives back the first request's, a sent resend replaces it", async () => {
  const unreachable = await new Promise<number>((resolve) => {
    import("node:net").then(({ createServer }) => {
      const server = createServer().listen(0, "127.0.0.1", () => {
        const { port } = server.address() as { port: number };
        server.close(() => resolve(port));
      });
    });
  });
  const keep = process.env.BEACHHERO_TEST_SMTP_PORT;
  process.env.BEACHHERO_TEST_SMTP_PORT = String(unreachable);
  const { buildConfig } = await import("../src/lib/better-auth/config.ts");
  const broken = buildConfig();
  process.env.BEACHHERO_TEST_SMTP_PORT = keep;
  try {
    const email = `dest-${randomUUID().slice(0, 8)}@example.test`;
    const first = await request(email, { next: "/upload" });
    assert.equal((await store.matchLink(codeStore(), first.browser, first.token, "sign-in"))?.next, "/upload");
    // Another tab of the same browser asks for Settings and that email fails: the first email keeps its destination,
    // for the button and for the code.
    await assert.rejects(broken.auth.api.signInMagicLink({
      headers: new Headers(), body: { email, metadata: { browser: first.browser, locale: "en", cookieKey: first.cookieKey, next: "/settings" } },
    }));
    assert.equal((await store.matchLink(codeStore(), first.browser, first.token, "sign-in"))?.next, "/upload", "the button");
    const code = await store.matchCode(codeStore(), first.cookieKey, first.code, "sign-in");
    assert.equal(code.status === "ok" ? code.next : null, "/upload", "the code");
    // A resend that is sent replaces the code, its button and its destination.
    const second = await request(email, { cookieKey: first.cookieKey, browser: first.browser, next: "/settings" });
    assert.equal(await store.matchLink(codeStore(), first.browser, first.token, "sign-in"), null, "the first button is gone");
    assert.equal((await store.matchLink(codeStore(), second.browser, second.token, "sign-in"))?.next, "/settings");
    // No destination in the request: none is sealed (a request always sends one; only older rows lack it).
    const plain = await request(`dest-none-${randomUUID().slice(0, 8)}@example.test`);
    assert.equal(Object.hasOwn((await store.matchLink(codeStore(), plain.browser, plain.token, "sign-in"))!, "next"), false);
    // A long destination the sign-in page accepts is sealed whole, and stays with the first email after a failed
    // resend (review finding: 2,091 characters were dropped before). One over the limit, or an unsafe one, is sealed
    // as the default, the same as every other step reads it (authReturnPath).
    const accepted = `/gallery?beach=uvita&q=${"x".repeat(2068)}`;
    assert.equal(accepted.length, 2091);
    assert.equal(authReturnPath(accepted), accepted);
    const longEmail = `dest-long-${randomUUID().slice(0, 8)}@example.test`;
    const long = await request(longEmail, { next: accepted });
    await assert.rejects(broken.auth.api.signInMagicLink({
      headers: new Headers(), body: { email: longEmail, metadata: { browser: long.browser, locale: "en", cookieKey: long.cookieKey, next: "/settings" } },
    }));
    assert.equal((await store.matchLink(codeStore(), long.browser, long.token, "sign-in"))?.next, accepted, "kept whole after the failed resend");
    const limit = `/gallery?q=${"x".repeat(MAX_RETURN_PATH_LENGTH - 11)}`;
    assert.equal(limit.length, MAX_RETURN_PATH_LENGTH);
    const atLimit = await request(`dest-limit-${randomUUID().slice(0, 8)}@example.test`, { next: limit });
    assert.equal((await store.matchLink(codeStore(), atLimit.browser, atLimit.token, "sign-in"))?.next, limit);
    for (const refused of [`${limit}x`, "https://example.test/upload", "//example.test", "/a\\b"]) {
      const over = await request(`dest-over-${randomUUID().slice(0, 8)}@example.test`, { next: refused });
      assert.equal((await store.matchLink(codeStore(), over.browser, over.token, "sign-in"))?.next, "/upload", refused.slice(0, 30));
    }
    // The row still holds nothing readable: the destination is sealed with the token.
    const { rows } = await stack.operator.query("select * from better_auth.sign_in_code");
    assert.equal(JSON.stringify(rows).includes("/settings"), false);
  } finally {
    await broken.pool.end();
  }
});
