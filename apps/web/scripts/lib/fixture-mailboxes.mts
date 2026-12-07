import { randomUUID } from "node:crypto";

// Remembers every synthetic address a test tries, before it is used, so cleanup
// also covers attempts that failed part way and were then retried.
export function fixtureMailboxes(accountFor: (email: string) => string, remove: (accountId: string) => Promise<unknown>) {
  const attempted = new Set<string>();
  return {
    next(prefix: string) {
      const email = `${prefix}-${randomUUID()}@example.test`;
      attempted.add(email);
      return email;
    },
    // One failure never stops the others. What failed stays listed.
    async cleanUp() {
      const failures: unknown[] = [];
      for (const email of attempted) {
        try {
          const accountId = accountFor(email);
          if (accountId) await remove(accountId);
          attempted.delete(email);
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length) throw new AggregateError(failures, "Synthetic account cleanup was incomplete");
    },
  };
}
