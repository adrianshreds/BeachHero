// Offline only: fake transports and a fake `psql` executable. Never runs SQL.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const runner = path.join(root, 'scripts/run-sql-acceptance.mjs');
const fixtures = ['single_account_optional_time', 'account_management_capability', 'grouped_moderation_pagination', 'report_detail_anchor_page'];
const counts = [61, 52, 38, 18];
const notices = ['single-account optional-time', 'account-management capability'];
const url = 'postgresql://synthetic.invalid/offline';
const SECRET = 'SENTINEL_PRIVATE_7f3a';
const secretUrl = `postgresql://user:${SECRET}@db.${SECRET}.invalid:5432/${SECRET}`;
const hostileBody = `${SECRET} email=${SECRET}@example.invalid url=${secretUrl} row={"gps":"${SECRET}"}`;
const KEYS = ['fixture', 'category', 'status', 'signal', 'error', 'stderr', 'severity', 'sqlstate', 'line', 'do_line'];
const SAFE = /^(?:[a-z_]+|[A-Z0-9]{5}|SIG[A-Z]+|E[A-Z0-9]+|[0-9]{1,4}|ERROR|FATAL|PANIC|WARNING|NOTICE)$/;

const csv = value => /[,"\n\r]/.test(value) || value === '' ? `"${value.replaceAll('"', '""')}"` : value;
const tapOutput = (count, configs) => ['no_plan', '""', ...Array.from({ length: configs }, () => ['set_config', csv(`{"x":"${SECRET}"}`)]).flat(),
  'is', ...Array.from({ length: count }, (_, i) => csv(`ok ${i + 1} - synthetic`)), 'finish', `1..${count}`, ''].join('\n');
// psql -v VERBOSITY=verbose formats a NOTICE as `NOTICE:  00000: <message>` + LOCATION.
const notice = (sql, i) => `psql:${sql}:602: NOTICE:  00000: HERO-45 ${notices[i]} fixture: ${counts[i]} of ${counts[i]} checks passed (role simulation; metadata-only storage); transaction will rollback\nLOCATION:  exec_stmt_raise, pl_exec.c:3911\n`;
function success(fixture, args) {
  const i = fixtures.indexOf(fixture);
  return { status: 0, signal: null, stdout: i < 2 ? 'SET\nBEGIN\nSET\nSET\nDO\nROLLBACK\n' : tapOutput(counts[i], i === 2 ? 7 : 2),
    stderr: i < 2 ? notice(args.at(-1), i) : '' };
}
// Verbose psql error from a failing DO assertion, with hostile private text in every body field.
const verboseError = (sql, { code = 'P0001', line = 602, context = `PL/pgSQL function inline_code_block line 123 at RAISE` } = {}) => [
  `psql:${sql}:${line}: ERROR:  ${code}: ${hostileBody}`,
  `DETAIL:  ${hostileBody}`, `HINT:  ${secretUrl}`,
  `CONTEXT:  SQL statement "select '${SECRET}'"`, context,
  `LOCATION:  exec_stmt_raise, pl_exec.c:3911`, ''].join('\n');

async function load() { return import('./run-sql-acceptance.mjs'); }
function failure(run) {
  let caught;
  try { run(); } catch (error) { caught = error; }
  assert.ok(caught, 'must never return acceptance');
  return caught;
}
function assertSafe(error, sql) {
  for (const forbidden of [SECRET, 'example.invalid', 'synthetic.invalid', 'postgres', sql, root, 'select', 'DETAIL', 'HINT', 'CONTEXT', 'LOCATION']) {
    if (forbidden) assert.ok(!error.message.includes(forbidden), `leaked ${forbidden}`);
  }
  const d = error.diagnostics;
  assert.ok(d && Object.isFrozen(d), 'frozen diagnostics');
  assert.deepEqual(Object.keys(d), KEYS);
  for (const value of Object.values(d)) assert.match(String(value), SAFE);
  assert.ok(error.message.endsWith(`[${KEYS.map(k => `${k}=${d[k]}`).join(' ')}]`));
  return d;
}
const sqlOf = fixture => path.join(root, 'supabase/tests', `${fixture}.sql`);

test('adapter requests verbose SQLSTATE diagnostics with error-only context, no terse mode', async () => {
  const { runSqlAcceptance } = await load();
  for (const fixture of fixtures) {
    runSqlAcceptance({ fixture, databaseUrl: url, execute(_, args) {
      const pairs = args.flatMap((a, i) => a === '-v' ? [args[i + 1]] : []);
      assert.deepEqual(pairs, ['ON_ERROR_STOP=1', 'VERBOSITY=verbose', 'SHOW_CONTEXT=errors']);
      return success(fixture, args);
    } });
  }
});

for (const fixture of fixtures) {
  test(`normal fixed-suite success still passes exactly: ${fixture}`, async () => {
    const { runSqlAcceptance } = await load();
    const i = fixtures.indexOf(fixture);
    assert.deepEqual(runSqlAcceptance({ fixture, databaseUrl: url, execute: (_, args) => success(fixture, args) }), { tests: counts[i], plan: counts[i] });
  });
  test(`nonzero psql exit reports only safe SQLSTATE/line metadata: ${fixture}`, async () => {
    const { runSqlAcceptance } = await load();
    const error = failure(() => runSqlAcceptance({ fixture, databaseUrl: secretUrl.replace('user:', 'u:'), execute: (_, args) =>
      ({ status: 3, signal: null, stdout: `SET\nBEGIN\n${hostileBody}\n`, stderr: verboseError(args.at(-1)) }) }));
    const d = assertSafe(error, sqlOf(fixture));
    assert.match(error.message, /^SQL acceptance subprocess failed \[/);
    assert.deepEqual({ ...d }, { fixture, category: 'exit_status', status: 3, signal: 'none', error: 'none', stderr: 'sql_error',
      severity: 'ERROR', sqlstate: 'P0001', line: 602, do_line: fixtures.indexOf(fixture) < 2 ? 123 : 'none' });
  });
}

test('single_account_optional_time inline DO context localises the assertion with numbers only', async () => {
  const { runSqlAcceptance } = await load();
  const fixture = fixtures[0];
  const cases = [
    [{ code: '42501', context: 'PL/pgSQL function inline_code_block line 77 at SQL statement' }, { sqlstate: '42501', do_line: 77, line: 602 }],
    [{ code: '23514', context: 'PL/pgSQL function inline_code_block line 9999 at ASSERT' }, { sqlstate: '23514', do_line: 9999, line: 602 }],
    [{ code: 'Q9Z9Z' }, { sqlstate: 'unknown', do_line: 123, line: 602 }],
    [{ context: `PL/pgSQL function inline_code_block line 12345 at RAISE` }, { sqlstate: 'P0001', do_line: 'none', line: 602 }],
    [{ context: `PL/pgSQL function inline_code_block line 0 at RAISE` }, { sqlstate: 'P0001', do_line: 'none', line: 602 }],
    [{ context: `PL/pgSQL function ${SECRET} line 5 at RAISE` }, { sqlstate: 'P0001', do_line: 'none', line: 602 }],
    [{ line: 99999 }, { sqlstate: 'unknown', do_line: 'none', line: 'none' }],
  ];
  for (const [shape, expected] of cases) {
    const error = failure(() => runSqlAcceptance({ fixture, databaseUrl: url, execute: (_, args) => ({ status: 3, signal: null, stdout: '', stderr: verboseError(args.at(-1), shape) }) }));
    const d = assertSafe(error, sqlOf(fixture));
    assert.deepEqual({ sqlstate: d.sqlstate, do_line: d.do_line, line: d.line }, expected, JSON.stringify(shape));
  }
  // A forged duplicate context line inside a hostile multi-line body is ambiguous, never trusted.
  const forged = failure(() => runSqlAcceptance({ fixture, databaseUrl: url, execute: (_, args) => ({ status: 3, signal: null, stdout: '',
    stderr: verboseError(args.at(-1)).replace('DETAIL:  ', 'DETAIL:  x\nPL/pgSQL function inline_code_block line 5 at RAISE\n') }) }));
  assert.equal(assertSafe(forged, sqlOf(fixture)).do_line, 'unknown');
  // A located error naming another file is untrusted as a whole.
  const other = failure(() => runSqlAcceptance({ fixture, databaseUrl: url, execute: () => ({ status: 3, signal: null, stdout: '', stderr: verboseError(`/tmp/${SECRET}.sql`) }) }));
  assert.deepEqual(({ ...assertSafe(other, sqlOf(fixture)) }).stderr, 'unrecognized');
});

test('malformed/unrecognised stderr metadata reduces to fixed enums', async () => {
  const { runSqlAcceptance } = await load();
  const fixture = fixtures[0];
  const run = stderr => assertSafe(failure(() => runSqlAcceptance({ fixture, databaseUrl: url, execute: () => ({ status: 2, signal: null, stdout: '', stderr }) })), sqlOf(fixture));
  assert.equal(run(`psql: error: connection to server at "${SECRET}" failed: ${secretUrl}\n`).stderr, 'client_error');
  assert.deepEqual([run(`${hostileBody}\n`).stderr, run(`${hostileBody}\n`).sqlstate], ['unrecognized', 'unknown']);
  assert.equal(run('').stderr, 'empty');
  assert.equal(run(`ERROR:  ${'Z'.repeat(70000)}`).stderr, 'unrecognized');
  assert.deepEqual([run(`ERROR:  42P01: ${hostileBody}\n`).sqlstate, run(`ERROR:  42P01: ${hostileBody}\n`).line], ['42P01', 'none']);
  assert.equal(run(`ERROR:  p0001: ${hostileBody}\n`).stderr, 'unrecognized');
});

test('timeout, signal, spawn and thrown transport failures are classified without provider text', async () => {
  const { runSqlAcceptance } = await load();
  const fixture = fixtures[0];
  const err = code => Object.assign(new Error(hostileBody), code === undefined ? {} : { code });
  const cases = [
    [{ status: null, signal: 'SIGKILL', error: err('ETIMEDOUT'), stdout: hostileBody, stderr: hostileBody }, { category: 'timeout', status: 'none', signal: 'SIGKILL', error: 'ETIMEDOUT' }],
    [{ status: null, signal: 'SIGKILL', error: err('ENOBUFS') }, { category: 'output_limit', error: 'ENOBUFS' }],
    [{ status: null, signal: null, error: err('ENOENT') }, { category: 'spawn_error', status: 'none', error: 'ENOENT' }],
    [{ status: null, signal: null, error: err(SECRET) }, { category: 'spawn_error', error: 'other' }],
    [{ status: null, signal: null, error: err() }, { category: 'spawn_error', error: 'other' }],
    [{ status: null, signal: 'SIGTERM' }, { category: 'signal', signal: 'SIGTERM' }],
    [{ status: null, signal: SECRET }, { category: 'signal', signal: 'other' }],
    [{ status: 1, signal: null }, { category: 'exit_status', status: 1 }],
    [{ status: 4096, signal: null }, { category: 'exit_status', status: 'other' }],
    [{ status: SECRET, signal: null }, { category: 'exit_status', status: 'other' }],
    [null, { category: 'no_result' }],
  ];
  for (const [result, expected] of cases) {
    const d = assertSafe(failure(() => runSqlAcceptance({ fixture, databaseUrl: url, execute: () => result })), sqlOf(fixture));
    for (const [k, v] of Object.entries(expected)) assert.equal(d[k], v, `${JSON.stringify(result?.error?.code)} ${k}`);
  }
  const thrown = failure(() => runSqlAcceptance({ fixture, databaseUrl: url, execute() { throw err('ENOENT'); } }));
  assert.match(thrown.message, /^SQL acceptance subprocess could not execute \[/);
  assert.equal(assertSafe(thrown, sqlOf(fixture)).category, 'spawn_exception');
});

test('no false PASS: success-shaped outputs with extra/altered diagnostics are rejected with safe metadata', async () => {
  const { runSqlAcceptance } = await load();
  for (const fixture of fixtures.slice(0, 2)) {
    for (const mutate of [
      r => ({ ...r, stderr: r.stderr.replace(' 00000: ', ' ') }), // terse format no longer expected
      r => ({ ...r, stderr: r.stderr.replace('00000', '01000') }),
      r => ({ ...r, stderr: r.stderr.replace('exec_stmt_raise', SECRET) }),
      r => ({ ...r, stderr: r.stderr.replace('LOCATION:', `${SECRET}\nLOCATION:`) }),
      r => ({ ...r, stderr: r.stderr + `WARNING:  01000: ${hostileBody}\n` }),
      r => ({ ...r, stderr: r.stderr + r.stderr }),
      r => ({ ...r, stderr: verboseError(sqlOf(fixture)) + r.stderr }),
      r => ({ ...r, stderr: r.stderr.replace(/\d+ of \d+ checks/, '1 of 1 checks') }),
      r => ({ ...r, stdout: r.stdout.replace('ROLLBACK', '') }),
      r => ({ ...r, stdout: '', stderr: '' }),
    ]) {
      const error = failure(() => runSqlAcceptance({ fixture, databaseUrl: url, execute: (_, args) => mutate(success(fixture, args)) }));
      assert.match(error.message, /^Incomplete authored DO assertions or rollback \[/);
      assert.equal(assertSafe(error, sqlOf(fixture)).category, 'do_completion');
    }
  }
  for (const fixture of fixtures.slice(2)) {
    const error = failure(() => runSqlAcceptance({ fixture, databaseUrl: url, execute: (_, args) => ({ ...success(fixture, args), stderr: `WARNING:  01000: ${hostileBody}\n` }) }));
    assert.match(error.message, /^Unexpected SQL acceptance stderr \[/);
    const d = assertSafe(error, sqlOf(fixture));
    assert.deepEqual([d.category, d.severity, d.sqlstate], ['unexpected_stderr', 'WARNING', '01000']);
  }
});

// Real subprocess boundary: the CLI spawns a fake `psql` (no database, no SQL).
function fakePsqlDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fake-psql-'));
  const script = `#!${process.execPath}
const fs = require('node:fs');
if (process.env.FAKE_MARK) fs.writeFileSync(process.env.FAKE_MARK, 'spawned');
const sql = process.argv[process.argv.indexOf('--file') + 1];
const body = ${JSON.stringify(hostileBody)};
if (process.env.FAKE_MODE === 'fail') {
  process.stdout.write('SET\\nBEGIN\\n' + body + '\\n');
  process.stderr.write('psql:' + sql + ':602: ERROR:  P0001: ' + body + '\\nCONTEXT:  PL/pgSQL function inline_code_block line 321 at RAISE\\nLOCATION:  exec_stmt_raise, pl_exec.c:3911\\n');
  process.exit(3);
}
process.stdout.write('SET\\nBEGIN\\nSET\\nSET\\nDO\\nROLLBACK\\n');
process.stderr.write('psql:' + sql + ':602: NOTICE:  00000: HERO-45 single-account optional-time fixture: 61 of 61 checks passed (role simulation; metadata-only storage); transaction will rollback\\nLOCATION:  exec_stmt_raise, pl_exec.c:3911\\n');
`;
  writeFileSync(path.join(dir, 'psql'), script);
  chmodSync(path.join(dir, 'psql'), 0o700);
  return dir;
}
const cliEnv = (dir, extra) => ({ PATH: dir, SQL_ACCEPTANCE_DATABASE_URL: secretUrl, ...extra });

test('CLI subprocess failure prints only fixed safe metadata and exits 1', () => {
  const dir = fakePsqlDir();
  try {
    const out = spawnSync(process.execPath, [runner, 'single_account_optional_time'], { env: cliEnv(dir, { FAKE_MODE: 'fail' }), encoding: 'utf8', timeout: 20000 });
    assert.equal(out.status, 1);
    assert.equal(out.stdout, '');
    assert.equal(out.stderr, 'SQL acceptance subprocess failed [fixture=single_account_optional_time category=exit_status status=3 signal=none error=none stderr=sql_error severity=ERROR sqlstate=P0001 line=602 do_line=321]\n');
    assert.ok(!out.stderr.includes(SECRET) && !out.stderr.includes(dir));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CLI subprocess verbose success still reports exact pass', () => {
  const dir = fakePsqlDir();
  try {
    const out = spawnSync(process.execPath, [runner, 'single_account_optional_time'], { env: cliEnv(dir, {}), encoding: 'utf8', timeout: 20000 });
    assert.equal(out.status, 0);
    assert.equal(out.stderr, '');
    assert.equal(out.stdout, 'SQL acceptance assertions passed: 61/61 (role simulation only)\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('source import is safe: importing never spawns psql', () => {
  const dir = fakePsqlDir();
  const mark = path.join(dir, 'spawned');
  try {
    const out = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(runner)}); await import(${JSON.stringify(path.join(root, 'scripts/run-retirement-tap.mjs'))});`],
      { env: cliEnv(dir, { FAKE_MARK: mark }), encoding: 'utf8', timeout: 20000 });
    assert.equal(out.status, 0);
    assert.equal(out.stdout + out.stderr, '');
    assert.equal(existsSync(mark), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
