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
  if (cells.shift() !== 'no_plan' || cells.shift() !== '') throw new Error('Missing no_plan result');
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
  const args = ['-X', '--no-password', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse', '--dbname', databaseUrl];
  // Session setup is separate from the fixture's own BEGIN/ROLLBACK. Notice
  // level is needed for DO completion; TAP extension-exists notices are muted.
  args.push('-c', `SET client_min_messages = ${suite.notice ? 'notice' : 'warning'}`);
  if (!suite.notice) args.push('--csv', '-q');
  args.push('--file', sql);
  let result;
  try {
    result = execute('psql', args, { encoding: 'utf8', shell: false, timeout: 120000,
      killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 });
  } catch { throw new Error('SQL acceptance subprocess could not execute'); }
  if (!result || result.error || result.signal || result.status !== 0) throw new Error('SQL acceptance subprocess failed');
  if (!suite.notice) {
    if (result.stderr?.trim()) throw new Error('Unexpected SQL acceptance stderr');
    return parseAcceptanceCsv(result.stdout, fixture);
  }
  // Require both the authored final counter notice and the completed rollback.
  // No generic stderr tolerance: exactly this psql file/line NOTICE is allowed.
  const expected = `HERO-45 ${suite.notice} fixture: ${suite.count} of ${suite.count} checks passed (role simulation; metadata-only storage); transaction will rollback`;
  const prefix = `psql:${sql}:`;
  const stderr = result.stderr?.trim() ?? '';
  if (!stderr.startsWith(prefix) || !/^\d+: NOTICE:  /.test(stderr.slice(prefix.length)) ||
      stderr.slice(prefix.length).replace(/^\d+: NOTICE:  /, '') !== expected ||
      result.stdout?.trim() !== 'SET\nBEGIN\nSET\nSET\nDO\nROLLBACK') {
    throw new Error('Incomplete authored DO assertions or rollback');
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
