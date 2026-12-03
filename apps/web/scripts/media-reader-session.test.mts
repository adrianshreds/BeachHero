import assert from "node:assert/strict";
import { test } from "node:test";
import { createMediaReaderSession } from "../src/lib/supabase/media-reader-session.ts";

const ROLE = "beachhero_media_reader";
const START = 1_000_000;
const FIRST_EXPIRY = 1_120_000;
const session = (token: string, role = ROLE, expiresAt = FIRST_EXPIRY) => ({
  token,
  claims: { role, exp: expiresAt / 1000 },
});

function setup(issueVerifiedSession: () => Promise<ReturnType<typeof session> | null>) {
  let time = START;
  const bound: (() => Promise<string>)[] = [];
  const getReader = createMediaReaderSession({
    issueVerifiedSession,
    bindReader: (accessToken) => {
      bound.push(accessToken);
      return { accessToken };
    },
    now: () => time,
  });
  return { getReader, bound, setTime: (now: number) => { time = now; } };
}

test("the reader keeps the exact verified token while it is still fresh", async () => {
  const { getReader, bound } = setup(async () => session("fixture-first"));
  const reader = await getReader();
  assert.ok(reader);
  assert.equal(await getReader(), reader);
  assert.equal(await reader.accessToken(), "fixture-first");
  assert.equal(bound.length, 1);
});

test("an expired token cannot be used, including by an already returned reader", async () => {
  const { getReader, bound, setTime } = setup(async () => session("fixture-first"));
  const reader = await getReader();
  assert.ok(reader);
  setTime(FIRST_EXPIRY);
  await assert.rejects(reader.accessToken(), /no longer active/);
  assert.equal(await getReader(), null, "renewal cannot bind claims with a past expiry");
  assert.equal(bound.length, 1);
});

test("concurrent renewal binds the new verified token once and invalidates the previous reader", async () => {
  const responses = [session("fixture-first"), session("fixture-renewed", ROLE, FIRST_EXPIRY + 90_000)];
  const { getReader, bound, setTime } = setup(async () => responses.shift() ?? null);
  const previous = await getReader();
  assert.ok(previous);
  setTime(FIRST_EXPIRY - 30_000);
  const [first, second] = await Promise.all([getReader(), getReader()]);
  assert.ok(first);
  assert.equal(second, first);
  assert.equal(await first.accessToken(), "fixture-renewed");
  await assert.rejects(previous.accessToken(), /no longer active/);
  assert.equal(bound.length, 2);
});

test("renewal with another role refuses the replacement and the still-unexpired token", async () => {
  const responses = [session("fixture-first"), session("fixture-unexpected", "authenticated", FIRST_EXPIRY + 90_000)];
  const { getReader, bound, setTime } = setup(async () => responses.shift() ?? null);
  const previous = await getReader();
  assert.ok(previous);
  setTime(FIRST_EXPIRY - 30_000);
  assert.equal(await getReader(), null);
  await assert.rejects(previous.accessToken(), /no longer active/);
  assert.equal(bound.length, 1);
});

test("missing verification creates no reader", async () => {
  const { getReader, bound } = setup(async () => null);
  assert.equal(await getReader(), null);
  assert.equal(bound.length, 0);
});

test("a renewal error denies reads during retry delay and a later success uses a new token", async () => {
  let issued = 0;
  const { getReader, bound, setTime } = setup(async () => {
    issued++;
    if (issued === 1) return session("fixture-first");
    if (issued === 2) throw new Error("fixture provider unavailable");
    return session("fixture-recovered", ROLE, FIRST_EXPIRY + 90_000);
  });
  const previous = await getReader();
  assert.ok(previous);
  setTime(FIRST_EXPIRY - 30_000);
  const pending = getReader();
  await assert.rejects(previous.accessToken(), /no longer active/);
  assert.equal(await pending, null);
  assert.equal(await getReader(), null);
  assert.equal(issued, 2);
  setTime(FIRST_EXPIRY - 25_000);
  const recovered = await getReader();
  assert.ok(recovered);
  assert.equal(await recovered.accessToken(), "fixture-recovered");
  assert.equal(bound.length, 2);
});
