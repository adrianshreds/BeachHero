import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixtures = ['single_account_optional_time', 'account_management_capability', 'grouped_moderation_pagination', 'report_detail_anchor_page'];
const root = fileURLToPath(new URL('..', import.meta.url));
const workflow = readFileSync(new URL('../.github/workflows/supabase.yml', import.meta.url), 'utf8');
function validate(wf) {
  const source = readFileSync(new URL('./validate-supabase.mjs', import.meta.url), 'utf8')
    .replace(/^#!.*\n/, '').replace(/^import .*;\n/gm, '')
    .replace('const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");', `const root = ${JSON.stringify(root)};`);
  const state = { exitCode: undefined, exit(code) { this.exitCode = code; throw new Error('validator-stop'); } };
  try {
  vm.runInNewContext(source, { path, existsSync, readdirSync, process: state,
    readFileSync(file, encoding) { return String(file).endsWith('.github/workflows/supabase.yml') ? wf : readFileSync(file, encoding); },
    console: { log() {}, error() {} },
  }, { timeout: 5000 });
  } catch (error) { if (error.message !== 'validator-stop') throw error; }
  return state.exitCode;
}
for (const fixture of fixtures) {
  const command = `node scripts/run-sql-acceptance.mjs ${fixture}`;
  test(`runtime registers exact executable ${fixture}`, () => {
    assert.ok(workflow.includes(`        run: ${command}\n`));
  });
  for (const [label, mutate] of Object.entries({
    omitted: text => text.replace(command, 'true'),
    comment: text => text.replace(command, `true # ${command}`),
    disabled: text => text.replace(`        run: ${command}`, `        if: false\n        run: ${command}`),
    miswired: text => text.replace(command, `${command}_wrong`),
    masked: text => text.replace(command, `${command} || true`),
    ignored: text => text.replace(`        run: ${command}`, `        continue-on-error: true\n        run: ${command}`),
  })) test(`validator rejects ${label} ${fixture}`, () => assert.equal(validate(mutate(workflow)), 1));
}
test('validator accepts original workflow', () => assert.equal(validate(workflow), undefined));

const counts = [61, 52, 38, 18];
const notices = ['single-account optional-time', 'account-management capability'];
const csv = value => /[,"\n\r]/.test(value) || value === '' ? `"${value.replaceAll('"', '""')}"` : value;
function tapOutput(count, configs) {
  return ['no_plan', '""', ...Array.from({ length: configs }, () => ['set_config', csv('{"synthetic":"ok 999,\nnot ok 4"}')]).flat(),
    'is', ...Array.from({ length: count }, (_, i) => csv(`ok ${i + 1} - synthetic, assertion`)), 'finish', `1..${count}`, ''].join('\n');
}
function success(fixture, args) {
  const index = fixtures.indexOf(fixture);
  const count = counts[index];
  return { status: 0, signal: null, stdout: index < 2 ? 'SET\nBEGIN\nSET\nSET\nDO\nROLLBACK\n' : tapOutput(count, index === 2 ? 7 : 2),
    // psql -v VERBOSITY=verbose: `NOTICE:  00000: <message>` plus one LOCATION line.
    stderr: index < 2 ? `psql:${args.at(-1)}:600: NOTICE:  00000: HERO-45 ${notices[index]} fixture: ${count} of ${count} checks passed (role simulation; metadata-only storage); transaction will rollback\nLOCATION:  exec_stmt_raise, pl_exec.c:3911\n` : '' };
}
const url = 'postgresql://synthetic.invalid/offline';
// Real psql --csv emits just the column header for a zero-row result.
// pgTAP no_plan() RETURNS SETOF boolean and RETURNs without a row.
// The TAP below is parser-only synthetic input, not a database acceptance run.
test('accepts the real zero-row no_plan CSV shape for both fixed TAP suites', async () => {
  const { parseAcceptanceCsv } = await import('./run-sql-acceptance.mjs');
  for (const [fixture, count, configs] of [
    ['grouped_moderation_pagination', 38, 7],
    ['report_detail_anchor_page', 18, 2],
  ]) {
    const output = tapOutput(count, configs).replace(/^no_plan\n""\n/, 'no_plan\n');
    const result = parseAcceptanceCsv(output, fixture);
    assert.equal(result.tests, count);
    assert.equal(result.plan, count);
  }
});
test('zero-row no_plan retains every strict TAP and framing refusal', async () => {
  const { parseAcceptanceCsv } = await import('./run-sql-acceptance.mjs');
  const valid = tapOutput(38, 7).replace(/^no_plan\n""\n/, 'no_plan\n');
  const config = `set_config\n${csv('{"synthetic":"ok 999,\nnot ok 4"}')}\n`;
  const invalid = [
    ['missing no_plan header', valid.replace(/^no_plan\n/, '')],
    ['unknown acknowledgement data', valid.replace(/^no_plan\n/, 'no_plan\nunexpected\n')],
    ['failed assertion', valid.replace('ok 1 - synthetic, assertion', 'not ok 1 - synthetic, assertion')],
    ['wrong plan', valid.replace('1..38\n', '1..37\n')],
    ['missing configuration', valid.replace(config, '')],
    ['missing finish', valid.replace('finish\n1..38\n', '')],
    ['output after finish', `${valid}is\n"ok 39 - extra"\n`],
    ['duplicate ordinal', valid.replace('ok 2 - synthetic, assertion', 'ok 1 - synthetic, assertion')],
  ];
  for (const [name, output] of invalid) {
    assert.notEqual(output, valid, `counterexample changed: ${name}`);
    assert.throws(() => parseAcceptanceCsv(output, 'grouped_moderation_pagination'), undefined, name);
  }
});
for (const fixture of fixtures) {
  test(`fixed runner executes exact complete fixture: ${fixture} (fake transport)`, async () => {
    const { runSqlAcceptance } = await import('./run-sql-acceptance.mjs');
    let calls = 0;
    const result = runSqlAcceptance({ fixture, databaseUrl: url, execute(command, args, options) {
      calls++;
      assert.equal(command, 'psql');
      assert.equal(args.at(-1), path.join(root, 'supabase/tests', `${fixture}.sql`));
      for (const flag of ['-X', '--no-password', 'ON_ERROR_STOP=1', 'VERBOSITY=verbose', 'SHOW_CONTEXT=errors', '--file']) assert.ok(args.includes(flag));
      assert.ok(!args.includes('--single-transaction'));
      assert.equal(options.shell, false);
      assert.equal(options.killSignal, 'SIGKILL');
      assert.ok(options.timeout > 0 && options.maxBuffer > 0);
      return success(fixture, args);
    } });
    assert.equal(calls, 1);
    assert.deepEqual(result, { tests: counts[fixtures.indexOf(fixture)], plan: counts[fixtures.indexOf(fixture)] });
  });
  for (const [label, change] of Object.entries({
    exit: r => ({ ...r, status: 3 }), signal: r => ({ ...r, signal: 'SIGTERM' }),
    spawn: r => ({ ...r, error: new Error('synthetic') }),
    stderr: r => ({ ...r, stderr: r.stderr + 'ERROR: synthetic\n' }),
    empty: r => ({ ...r, stdout: '', stderr: '' }),
    partial: r => ({ ...r, stdout: r.stdout.replace('ROLLBACK', '').replace('ok 2 -', 'ok 9 -') }),
  })) test(`runner rejects ${label}: ${fixture}`, async () => {
    const { runSqlAcceptance } = await import('./run-sql-acceptance.mjs');
    assert.throws(() => runSqlAcceptance({ fixture, databaseUrl: url, execute: (_, args) => change(success(fixture, args)) }));
  });
}
for (const fixture of fixtures.slice(2)) {
  for (const [label, mutate] of Object.entries({
    notok: s => s.replace('ok 1 -', 'not ok 1 -'),
    todo: s => s.replace('ok 1 -', 'ok 1 - # TODO'),
    skip: s => s.replace('ok 1 -', 'ok 1 - # SKIP'),
    bailout: s => s.replace('ok 1 -', 'Bail out!'),
    malformed: s => s.replace('ok 1 -', 'ok -'),
    plan: s => s.replace(/1\.\.\d+\n$/, '1..1\n'),
    nofinish: s => s.replace('finish\n', ''),
    csv: s => s + '"unterminated',
    short: () => tapOutput(1, fixture.startsWith('grouped') ? 7 : 2),
  })) test(`semantic TAP rejects ${label}: ${fixture}`, async () => {
    const { runSqlAcceptance } = await import('./run-sql-acceptance.mjs');
    assert.throws(() => runSqlAcceptance({ fixture, databaseUrl: url, execute(_, args) {
      const result = success(fixture, args); return { ...result, stdout: mutate(result.stdout) };
    } }));
  });
}
test('rejects unknown fixture/target before transport and sanitizes thrown errors', async () => {
  const { runSqlAcceptance } = await import('./run-sql-acceptance.mjs');
  let calls = 0;
  for (const fixture of ['../other', 'toString', undefined]) assert.throws(() => runSqlAcceptance({ fixture, databaseUrl: url, execute() { calls++; } }));
  for (const databaseUrl of ['', undefined, 'https://synthetic.invalid']) assert.throws(() => runSqlAcceptance({ fixture: fixtures[0], databaseUrl, execute() { calls++; } }));
  assert.equal(calls, 0);
  assert.throws(() => runSqlAcceptance({ fixture: fixtures[0], databaseUrl: url, execute() { throw new Error('PRIVATE'); } }), error => !error.message.includes('PRIVATE'));
});
for (const [label, mutate] of Object.entries({
  job: s => s.replace('  rls:\n', '  rls:\n    if: false\n'),
  jobIgnored: s => s.replace('  rls:\n', '  rls:\n    continue-on-error: true\n'),
  target: s => s.replaceAll('SQL_ACCEPTANCE_DATABASE_URL:', 'WRONG_DATABASE_URL:'),
  offline: s => s.replace('node --test scripts/sql-acceptance-registration.test.mjs', 'true'),
  filter: s => s.replace('      - "scripts/run-sql-acceptance.mjs"', ''),
})) test(`validator rejects ${label}`, () => assert.equal(validate(mutate(workflow)), 1));
for (const fixture of fixtures.slice(0, 2)) {
  for (const [label, mutate] of Object.entries({
    noNotice: r => ({ ...r, stderr: '' }),
    wrongCount: r => ({ ...r, stderr: r.stderr.replace(/\d+ of \d+ checks/, '1 of 1 checks') }),
    duplicateNotice: r => ({ ...r, stderr: r.stderr + r.stderr }),
    missingDo: r => ({ ...r, stdout: r.stdout.replace('DO\n', '') }),
  })) test(`DO completion rejects ${label}: ${fixture}`, async () => {
    const { runSqlAcceptance } = await import('./run-sql-acceptance.mjs');
    assert.throws(() => runSqlAcceptance({ fixture, databaseUrl: url, execute: (_, args) => mutate(success(fixture, args)) }));
  });
}
