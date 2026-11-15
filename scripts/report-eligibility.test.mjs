import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const historical = readFileSync(new URL('20261102124000_media_galleries_and_footage_inbox.sql', migrations), 'utf8');
const definition = (source) => source.match(/create or replace function public\.submit_media_report\([\s\S]*?\n\$\$;/)?.[0];
const definitions = readdirSync(migrations).sort().map(name => definition(readFileSync(new URL(name, migrations), 'utf8'))).filter(Boolean);
const effective = definitions.at(-1);
const oldBranch = `(
          m.visibility = 'public'
          and m.moderation_status = 'approved'
          and m.status = 'ready'
        )`;
const oldComment = 'Reporter must be able to see the media under RLS rules (public approved or authorized).';
const newComment = 'Reporter must have public eligibility, ownership, moderation, or private authorization.';

// Source registration checks for this workflow's explicit event/job/step shape.
// These do not execute CI or register the separately gated SQL fixture.
for (const event of ['push', 'pull_request']) {
  test(`Supabase ${event} path filter includes offline reporting regressions`, () => {
    const workflow = readFileSync(new URL('../.github/workflows/supabase.yml', import.meta.url), 'utf8');
    const events = workflow.split('\njobs:')[0];
    const block = events.split(`\n  ${event}:\n`)[1]?.split(/\n  \w+:/)[0];
    assert.ok(block, `${event} event must exist`);
    const paths = block.split(/^    paths:\n/m)[1]?.split(/\n    \w+:/)[0];
    assert.ok(paths, `${event} paths must exist`);
    assert.match(paths, /^      - "scripts\/report-eligibility\.test\.mjs"$/m);
  });
}
test('Supabase offline validation executes reporting regressions', () => {
  const workflow = readFileSync(new URL('../.github/workflows/supabase.yml', import.meta.url), 'utf8');
  const job = workflow.split('\n  validate:\n')[1]?.split(/\n  [\w-]+:/)[0];
  assert.ok(job, 'offline validate job must exist');
  assert.doesNotMatch(job, /^    if:/m, 'offline job must run unconditionally');
  const step = job.split(/(?=^      - name: )/m).find(block =>
    /^        run: node --test scripts\/report-eligibility\.test\.mjs$/m.test(block));
  assert.ok(step, 'offline job must execute node --test scripts/report-eligibility.test.mjs');
  assert.doesNotMatch(step, /^        (?:if|continue-on-error|working-directory):/m);
});

test('effective report RPC delegates public eligibility to canonical helper', () => {
  assert.match(effective, /public\.public_media_eligible\(m\.id\)/);
  assert.ok(!effective.includes(oldBranch));
});
test('entire RPC differs only in public branch and explanatory comment', () => {
  const original = definition(historical);
  assert.ok(original.includes(oldBranch));
  assert.equal(effective, original.replace(oldBranch, 'public.public_media_eligible(m.id)').replace(oldComment, newComment));
});
test('auth, errors, owner/moderator/private branches and insert remain intact', () => {
  for (const text of ["if auth.uid() is null", "'authentication required'", "'report reason is required'", "'media not found'", 'or m.photographer_id = auth.uid()', 'or public.is_moderator()', 'or public.surfer_can_view_media(m.id)', 'insert into public.moderation_reports', "'open'"]) assert.ok(effective.includes(text), text);
  assert.doesNotMatch(effective, /\b(update|delete|on conflict)\b/i);
});
test('server caller retains authenticated RPC contract', () => {
  const caller = readFileSync(new URL('../apps/web/src/app/actions/media-report.ts', import.meta.url), 'utf8');
  assert.match(caller, /supabase\.auth\.getUser\(\)/);
  assert.match(caller, /supabase\.rpc\("submit_media_report",/);
  for (const field of ['p_media_id: mediaId', 'p_reason: reason', 'p_details: details || null']) assert.ok(caller.includes(field));
});
test('forward migration replaces one function without changing ACLs or other objects', () => {
  const migration = readFileSync(new URL('20261112100000_owner_publication_report_eligibility.sql', migrations), 'utf8');
  const remainder = migration.replace(definition(migration), '').replace(/--[^\n]*/g, '').trim();
  assert.equal(remainder, "begin;\nset local lock_timeout = '3s';\n\n\n\ncommit;");
  assert.equal(definitions.length, 2);
  assert.match(historical, /revoke all on function public\.submit_media_report\(uuid, text, text\) from public;/);
  assert.match(historical, /grant execute on function public\.submit_media_report\(uuid, text, text\) to authenticated;/);
});
test('SQL fixture is rollback-only, collision refusing, with real role/RPC controls', () => {
  const fixture = readFileSync(new URL('../supabase/tests/owner_publication_reports.sql', import.meta.url), 'utf8');
  assert.match(fixture, /\nbegin;/);
  assert.match(fixture, /rollback;\s*$/);
  assert.doesNotMatch(fixture, /\b(delete from|truncate|commit;|on conflict|disable trigger)\b/i);
  for (const witness of ['fixture collision', 'set local role authenticated', 'set local role anon',
    'public.submit_media_report', 'public.public_media_eligible', 'public.surfer_can_view_media',
    'anonymous discovery positive control', 'report not persisted', 'blank reason validation/order',
    'unrelated/withdrawn/removed/missing', 'reports changed media moderation or publication',
    'owner/moderator branch changed', 'unexpected report count']) assert.ok(fixture.includes(witness), witness);
});

// Focused source guard, not a PL/pgSQL parser or database execution. In this
// SELECT, storage.objects exposes owner_id as well as the DO block variable.
function assertStorageCollisionVariableQualified(source) {
  const query = source.match(/from storage\.objects where name like ([^\n]+)/)?.[1];
  assert.ok(query, 'Storage namespace collision check must remain present');
  assert.doesNotMatch(query, /(?<![\w.])owner_id\b/, 'bare owner_id conflicts with storage.objects.owner_id');
  assert.match(query, /^report_fixture\.owner_id::text\|\|'\/%'\)/);
  assert.match(source, /do \$\$\s*<<report_fixture>>\s*declare\s+owner_id uuid/);
  assert.doesNotMatch(source, /#variable_conflict|set\s+(?:local\s+)?plpgsql\.variable_conflict/i);
}

test('report fixture qualifies the PL/pgSQL owner in Storage collision SELECT', () => {
  const source = readFileSync(new URL('../supabase/tests/owner_publication_reports.sql', import.meta.url), 'utf8');
  assertStorageCollisionVariableQualified(source);
});
test('source guard rejects the reviewer-reported bare owner_id regression', () => {
  const source = readFileSync(new URL('../supabase/tests/owner_publication_reports.sql', import.meta.url), 'utf8');
  const rejected = source.replace('name like report_fixture.owner_id::text', 'name like owner_id::text');
  assert.throws(() => assertStorageCollisionVariableQualified(rejected), /bare owner_id conflicts/);
});

function assertAclContract(source) {
  assert.doesNotMatch(source, /if has_function_privilege\('anon'/, 'false assumption: anon EXECUTE need not be absent');
  assert.match(source, /current_setting\('beachhero\.report_acl_before', true\)/);
  assert.match(source, /acl_before is distinct from acl_after/);
  assert.match(source, /if not has_function_privilege\('authenticated'/);
  const anonBlock = source.split("execute 'set local role anon';")[1]?.split("execute 'reset role';")[0];
  assert.ok(anonBlock);
  assert.match(anonBlock, /when insufficient_privilege then\s+if anon_can_execute then raise; end if;/);
  assert.match(anonBlock, /when sqlstate 'P0001' then\s+if not anon_can_execute or sqlerrm<>'authentication required' then raise; end if;/);
  assert.match(anonBlock, /if not denied then raise exception 'anon report accepted'/);
  assert.doesNotMatch(anonBlock, /when others/);
}
test('fixture compares captured ACL and requires exact anonymous denial for actual EXECUTE privilege', () => {
  assertAclContract(readFileSync(new URL('../supabase/tests/owner_publication_reports.sql', import.meta.url), 'utf8'));
});
test('ACL guard rejects historical false assumption even if denial checks remain', () => {
  const source = readFileSync(new URL('../supabase/tests/owner_publication_reports.sql', import.meta.url), 'utf8');
  const rejected = source + "\nif has_function_privilege('anon','public.submit_media_report(uuid,text,text)','EXECUTE') then raise exception 'report ACL changed'; end if;";
  assert.throws(() => assertAclContract(rejected), /false assumption/);
});
test('pre-migration ACL prelude captures identity, raw ACL and effective privileges without changing grants', () => {
  const before = readFileSync(new URL('../supabase/tests/owner_publication_reports_acl_before.sql', import.meta.url), 'utf8');
  const after = readFileSync(new URL('../supabase/tests/owner_publication_reports.sql', import.meta.url), 'utf8');
  const query = before.match(/  select jsonb_build_object[\s\S]*?::regprocedure;/)?.[0];
  assert.ok(query);
  assert.equal(after.split(query).length - 1, 2, 'compare immediately after migration and after report assertions');
  for (const text of ['p.oid', 'p.proowner', 'to_jsonb(p.proacl)', "'anon_execute'", "'authenticated_execute'", "set_config('beachhero.report_acl_before',acl_after::text,true)"]) assert.ok(before.includes(text), text);
  assert.doesNotMatch(before.replace(/--[^\n]*/g, ''), /\b(grant|revoke|commit|rollback|insert|update|delete)\b/i);
  assert.match(after, /if acl_before is null then raise exception 'pre-migration report ACL snapshot required'/);
});
