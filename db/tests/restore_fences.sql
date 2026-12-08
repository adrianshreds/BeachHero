-- HERO-16 restore proof fence (20261212130000). The table is the database owner's alone: no application
-- login, reader or sweeper may read or write it, and it accepts only well-formed ids. One transaction, rolled back.
\ir ready_fixture.sql
begin;

do $$
declare v_role text;
begin
  foreach v_role in array array['public', 'anon', 'authenticated', 'beachhero_media_reader', 'beachhero_sweeper',
    'bh_app', 'bh_better_auth_app', 'bh_sweep'] loop
    if v_role = 'public' then
      if exists (select 1 from information_schema.table_privileges
                 where table_schema = 'beachhero_private' and table_name = 'restore_fences' and grantee = 'PUBLIC')
      then raise exception 'FAIL: PUBLIC has a privilege on restore_fences'; end if;
    elsif exists (select 1 from pg_roles where rolname = v_role)
      and has_table_privilege(v_role, 'beachhero_private.restore_fences', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    then raise exception 'FAIL: % has a privilege on restore_fences', v_role; end if;
  end loop;
end $$;

insert into beachhero_private.restore_fences (session_id, nonce)
values (repeat('a1', 16), repeat('b2', 32));
do $$ begin
  begin
    insert into beachhero_private.restore_fences (session_id, nonce) values ('not-hex', repeat('b2', 32));
    raise exception 'FAIL: a malformed session id was accepted';
  exception when check_violation then null;
  end;
  begin
    insert into beachhero_private.restore_fences (session_id, nonce) values (repeat('c3', 16), 'short');
    raise exception 'FAIL: a malformed nonce was accepted';
  exception when check_violation then null;
  end;
end $$;

select 'HERO-16 restore fences: all checks passed' as result;
rollback;
