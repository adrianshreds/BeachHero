import assert from "node:assert/strict";
import { test } from "node:test";
import { fixtureMailboxes } from "./lib/fixture-mailboxes.mts";

test("cleanup covers every attempted address, including retries and partial failures", async () => {
  const accounts = new Map<string, string>();
  const removed: string[] = [];
  let broken = "first";
  const mailboxes = fixtureMailboxes((email) => accounts.get(email) ?? "", async (id) => {
    if (id === broken) throw new Error("removal failed");
    removed.push(id);
  });
  const first = mailboxes.next("synthetic");
  const noAccount = mailboxes.next("synthetic");
  const retry = mailboxes.next("synthetic");
  assert.equal(new Set([first, noAccount, retry]).size, 3);
  accounts.set(first, "first").set(retry, "retry").set("someone-else@example.test", "unrelated");

  await assert.rejects(mailboxes.cleanUp(), /cleanup was incomplete/);
  assert.deepEqual(removed, ["retry"]);
  broken = "";
  await mailboxes.cleanUp();
  assert.deepEqual(removed, ["retry", "first"]);
  await mailboxes.cleanUp();
  assert.deepEqual(removed, ["retry", "first"]);
});
