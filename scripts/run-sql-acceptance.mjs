#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseRetirementTap } from './run-retirement-tap.mjs';

// Fixed authored suite only. No caller-supplied SQL, command or path.
const suites = Object.freeze({
  single_account_optional_time: { count: 61, notice: 'single-account optional-time' },
  account_management_capability: { count: 52, notice: 'account-management capability' },
  grouped_moderation_pagination: { count: 38, configs: 7 },
  report_detail_anchor_page: { count: 18, configs: 2 },
});

// psql CSV preserves result-column names and quoted multiline cells. All
// authored SELECTs have one column. Do not grep stdout for apparently good TAP:
// set_config emits arbitrary JSON, while assertion diagnostics may be multiline.
function csvCells(text) {
  if (typeof text !== 'string') throw new Error('Missing SQL output');
  const cells = [];
  let i = 0;
  while (i < text.length) {
    let value = '';
    if (text[i] === '"') {
      i++;
      let closed = false;
      while (i < text.length) {
        if (text[i] === '"') {
          if (text[i + 1] === '"') { value += '"'; i += 2; }
          else { i++; closed = true; break; }
        } else value += text[i++];
      }
      if (!closed) throw new Error('Unterminated SQL CSV');
    } else {
      while (i < text.length && !['\r', '\n'].includes(text[i])) {
        if (text[i] === ',' || text[i] === '"') throw new Error('Unexpected SQL CSV column');
        value += text[i++];
      }
    }
    if (text[i] === '\r') i++;
    if (text[i] !== '\n') throw new Error('Incomplete SQL CSV record');
    i++;
    cells.push(value);
  }
  return cells;
}

export function parseAcceptanceCsv(output, fixture) {
  const suite = suites[fixture];
  if (!suite || suite.notice) throw new Error('Unknown TAP suite');
  const cells = csvCells(output);
  if (cells.shift() !== 'no_plan') throw new Error('Missing no_plan result');
  // pgTAP no_plan() returns zero rows. Older fixture transports included one
  // empty acknowledgement cell; accept that too without consuming TAP/config.
  if (cells[0] === '') cells.shift();
  let configs = 0;
  let finished = false;
  const tap = [];
  while (cells.length) {
    const header = cells.shift();
    if (finished) throw new Error('Output after finish');
    if (header === 'set_config') {
      if (!cells.length) throw new Error('Missing configuration result');
      cells.shift(); // exactly one cell, never interpreted as TAP
      configs++;
    } else if (['ok', 'is', 'throws_ok', 'finish'].includes(header)) {
      let rows = 0;
      while (cells.length && !['ok', 'is', 'throws_ok', 'finish', 'set_config'].includes(cells[0])) {
        tap.push(cells.shift()); rows++;
      }
      if (!rows) throw new Error('Empty assertion result');
      if (header === 'finish') finished = true;
    } else throw new Error('Unexpected SQL result column');
  }
  const result = parseRetirementTap(tap.join('\n'));
  if (!finished || configs !== suite.configs || result.tests !== suite.count) throw new Error('Incomplete authored TAP suite');
  return result;
}

// Safe failure metadata: ONLY fixed enums, validated small integers and an
// allowlisted SQLSTATE. Never stdout/stderr bodies, messages, queries, URL,
// credentials, paths or exception text. Diagnostic, not proof of a root cause.
const SIGNALS = new Set(['SIGKILL', 'SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'SIGABRT', 'SIGSEGV', 'SIGPIPE', 'SIGBUS']);
const SPAWN_ERRORS = new Set(['ENOENT', 'EACCES', 'EPERM', 'ETIMEDOUT', 'ENOBUFS', 'E2BIG', 'ENOMEM', 'EAGAIN']);
const SEVERITIES = ['ERROR', 'FATAL', 'PANIC', 'WARNING', 'NOTICE'];
const SQLSTATES = new Set([
  '00000', '01000', '0A000', '08001', '08006', '21000', '22001', '22003', '22004', '22007', '22008', '22012',
  '22023', '22P02', '23502', '23503', '23505', '23514', '23P01', '25001', '25P02', '28000', '28P01', '2BP01',
  '38000', '3D000', '3F000', '40001', '40P01', '42501', '42601', '42702', '42703', '42704', '42710', '42723',
  '42725', '42804', '42809', '42830', '42883', '42P01', '42P07', '42P10', '42P13', '42P17', '53300', '55000',
  '55P03', '57014', '57P01', '58P01', 'P0001', 'P0002', 'P0003', 'P0004', 'XX000',
]);
const MAX_STDERR_SCAN = 64 * 1024;
const LINE = /^[1-9][0-9]{0,3}$/;
const DO_CONTEXT = /^(?:CONTEXT:  )?PL\/pgSQL function inline_code_block line ([0-9]+) at [A-Za-z]/;

function reduceStderr(stderr, sql, doFixture) {
  if (typeof stderr !== 'string' || !stderr.trim()) return { stderr: 'empty', severity: 'none', sqlstate: 'none', line: 'none', do_line: 'none' };
  const unrecognized = { stderr: 'unrecognized', severity: 'unknown', sqlstate: 'unknown', line: 'none', do_line: 'none' };
  if (stderr.length > MAX_STDERR_SCAN) return unrecognized;
  const lines = stderr.split(/\r?\n/);
  const located = `psql:${sql}:`;
  let first;
  let client = false;
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index];
    if (/^psql: (?:error|fatal):/.test(raw)) { client = true; continue; }
    // [psql:<this fixture>:<line>: ]<SEVERITY>:  <SQLSTATE>[: <ignored body>]
    let lineText;
    let rest = raw;
    if (raw.startsWith(located)) {
      const m = /^([0-9]+): (.*)$/.exec(raw.slice(located.length));
      if (!m) continue;
      [, lineText, rest] = m;
    } else if (raw.startsWith('psql:')) continue; // another file: untrusted
    const m = /^([A-Z]+):  ([0-9A-Z]{5})(?::|$)/.exec(rest);
    if (!m || !SEVERITIES.includes(m[1])) continue;
    const lineOk = lineText === undefined || LINE.test(lineText);
    const hit = { index, severity: m[1], sqlstate: lineOk && SQLSTATES.has(m[2]) ? m[2] : 'unknown',
      line: lineText !== undefined && lineOk ? Number(lineText) : 'none', lineOk };
    first ??= hit;
    if (['ERROR', 'FATAL', 'PANIC'].includes(hit.severity)) { first = hit; break; }
  }
  if (!first) return client ? { stderr: 'client_error', severity: 'none', sqlstate: 'none', line: 'none', do_line: 'none' } : unrecognized;
  // Numeric DO-block line for the fixed DO fixtures only; ambiguity is never trusted.
  let do_line = 'none';
  if (doFixture && first.lineOk) {
    const found = lines.slice(first.index + 1).map(raw => DO_CONTEXT.exec(raw)).filter(Boolean);
    if (found.length > 1) do_line = 'unknown';
    else if (found.length === 1 && LINE.test(found[0][1])) do_line = Number(found[0][1]);
  }
  return { stderr: 'sql_error', severity: first.severity, sqlstate: first.sqlstate, line: first.line, do_line };
}

function classify(fixture, category, result, sql, doFixture) {
  if (!result || typeof result !== 'object') {
    return Object.freeze({ fixture, category: category ?? 'no_result', status: 'none', signal: 'none', error: 'none',
      stderr: 'empty', severity: 'none', sqlstate: 'none', line: 'none', do_line: 'none' });
  }
  const code = result.error && typeof result.error.code === 'string' ? result.error.code : undefined;
  const error = result.error ? (SPAWN_ERRORS.has(code) ? code : 'other') : 'none';
  const signal = result.signal ? (SIGNALS.has(result.signal) ? result.signal : 'other') : 'none';
  const status = result.status === null || result.status === undefined ? 'none'
    : Number.isInteger(result.status) && result.status >= 0 && result.status <= 255 ? result.status : 'other';
  category ??= result.error ? (code === 'ETIMEDOUT' ? 'timeout' : code === 'ENOBUFS' ? 'output_limit' : 'spawn_error')
    : result.signal ? 'signal' : 'exit_status';
  return Object.freeze({ fixture, category, status, signal, error, ...reduceStderr(result.stderr, sql, doFixture) });
}

function failure(prefix, diagnostics) {
  const error = new Error(`${prefix} [${Object.entries(diagnostics).map(([k, v]) => `${k}=${v}`).join(' ')}]`);
  error.diagnostics = diagnostics;
  return error;
}

/** Import-safe; injected transports are offline orchestration tests only. */
export function runSqlAcceptance({ fixture, databaseUrl, execute = spawnSync }) {
  if (!Object.hasOwn(suites, fixture)) throw new Error('Unknown SQL acceptance fixture');
  const suite = suites[fixture];
  let target;
  try { target = new URL(databaseUrl); } catch { /* fail closed */ }
  if (!target || !['postgres:', 'postgresql:'].includes(target.protocol) || !target.hostname || target.pathname.length < 2) {
    throw new Error('Explicit SQL_ACCEPTANCE_DATABASE_URL required');
  }
  const sql = fileURLToPath(new URL(`../supabase/tests/${fixture}.sql`, import.meta.url));
  // Verbose adds the SQLSTATE (and LOCATION) to messages; context only on errors.
  // Bodies are reduced to fixed fields above and never echoed.
  const args = ['-X', '--no-password', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-v', 'SHOW_CONTEXT=errors', '--dbname', databaseUrl];
  // Session setup is separate from the fixture's own BEGIN/ROLLBACK. Notice
  // level is needed for DO completion; TAP extension-exists notices are muted.
  args.push('-c', `SET client_min_messages = ${suite.notice ? 'notice' : 'warning'}`);
  if (!suite.notice) args.push('--csv', '-q');
  args.push('--file', sql);
  let result;
  try {
    result = execute('psql', args, { encoding: 'utf8', shell: false, timeout: 120000,
      killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 });
  } catch {
    throw failure('SQL acceptance subprocess could not execute', classify(fixture, 'spawn_exception', null, sql, false));
  }
  const doFixture = Boolean(suite.notice);
  if (!result || result.error || result.signal || result.status !== 0) {
    throw failure('SQL acceptance subprocess failed', classify(fixture, undefined, result, sql, doFixture));
  }
  if (!suite.notice) {
    if (result.stderr?.trim()) throw failure('Unexpected SQL acceptance stderr', classify(fixture, 'unexpected_stderr', result, sql, false));
    return parseAcceptanceCsv(result.stdout, fixture);
  }
  // Require both the authored final counter notice and the completed rollback.
  // No generic stderr tolerance: exactly this psql file/line NOTICE, with its
  // verbose `00000: ` SQLSTATE prefix and at most its one exact LOCATION line.
  const expected = `HERO-45 ${suite.notice} fixture: ${suite.count} of ${suite.count} checks passed (role simulation; metadata-only storage); transaction will rollback`;
  const prefix = `psql:${sql}:`;
  const [stderr, location, ...extra] = (result.stderr?.trim() ?? '').split('\n');
  if (!stderr.startsWith(prefix) || !/^\d+: NOTICE:  00000: /.test(stderr.slice(prefix.length)) ||
      stderr.slice(prefix.length).replace(/^\d+: NOTICE:  00000: /, '') !== expected ||
      (location !== undefined && !/^LOCATION:  exec_stmt_raise, pl_exec\.c:[1-9][0-9]{0,5}$/.test(location)) || extra.length ||
      result.stdout?.trim() !== 'SET\nBEGIN\nSET\nSET\nDO\nROLLBACK') {
    throw failure('Incomplete authored DO assertions or rollback', classify(fixture, 'do_completion', result, sql, doFixture));
  }
  return { tests: suite.count, plan: suite.count };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('Exactly one fixed fixture required');
    const result = runSqlAcceptance({ fixture: process.argv[2], databaseUrl: process.env.SQL_ACCEPTANCE_DATABASE_URL });
    console.log(`SQL acceptance assertions passed: ${result.tests}/${result.plan} (role simulation only)`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
