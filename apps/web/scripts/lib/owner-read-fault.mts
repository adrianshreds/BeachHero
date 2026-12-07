import assert from "node:assert/strict";
import type { createFixtureSql } from "./lifecycle-fixture-sql.mts";

type FixtureSql = ReturnType<typeof createFixtureSql>;

// Test infrastructure only. It makes the owner's profile read come back empty for ONE
// synthetic account right after that account's own profile write commits, so a real
// write is followed by a failed readback. Nothing in the app knows about it, no
// permission or grant is touched, and every other account and session behaves normally.
//
// How: while armed, an AFTER UPDATE trigger that only fires for that account's profile row
// marks the account as "deleted" in the private lifecycle table, which is the state the
// owner read already treats as "no profile". clear() removes the trigger, its function and
// that one row. The database role is the launcher's disposable one.
export function ownerReadFault(sql: FixtureSql, accountId: string) {
  assert.match(accountId, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, "A synthetic account id is required");
  const key = accountId.replaceAll("-", "");
  const trigger = `bh_fault_${key}`;
  const fn = `bh_test_fault.f_${key}`;
  const watched = (name: string) => sql(
    "select count(*) from pg_trigger where tgname = :'name' and not tgisinternal;", { name }).trim();
  return {
    // What the fault may never change: the owner read's grants and any other account's lifecycle state.
    snapshot: () => sql(`select
      (select coalesce(proacl::text, '-') from pg_proc where oid = 'public.own_public_profile()'::regprocedure) || '|' ||
      (select count(*) from beachhero_private.deleted_accounts where id::text <> :'id');`, { id: accountId }).trim(),
    arm() {
      sql(`create schema if not exists bh_test_fault;
        create or replace function ${fn}() returns trigger language plpgsql security definer set search_path = '' as $$
        begin
          insert into beachhero_private.deleted_accounts (id) values (new.id) on conflict do nothing;
          return null;
        end $$;
        drop trigger if exists ${trigger} on public.profiles;
        create trigger ${trigger} after update on public.profiles
          for each row when (new.id = :'id') execute function ${fn}();`, { id: accountId });
      assert.equal(watched(trigger), "1");
    },
    clear() {
      sql(`drop trigger if exists ${trigger} on public.profiles;
        drop function if exists ${fn}();
        delete from beachhero_private.deleted_accounts where id = :'id';
        do $$ begin drop schema bh_test_fault; exception when dependent_objects_still_exist or invalid_schema_name then null; end $$;`,
        { id: accountId });
      assert.equal(watched(trigger), "0");
    },
    // The one row the fault leaves behind while armed and after a faulted save.
    faulted: () => sql("select count(*) from beachhero_private.deleted_accounts where id = :'id';", { id: accountId }).trim() === "1",
  };
}
