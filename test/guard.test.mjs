// The Claude Code update guard (src/guard.mjs) with the STUB claude (test/stub-claude.mjs, no model): a version whose
// resume reads the summary boundary passes and is remembered; one that does not (STUB_IGNORE_BOUNDARY) fails, is
// remembered as failed, and status says so in one sentence; the version shipped as known good needs no check.
// node --test --test-concurrency=1 test/guard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome, ROOT, runBin } from './helpers.mjs';
import { runCheck, checkOf, guardLines, KNOWN_GOOD, readCheck, checkDue } from '../src/guard.mjs';
import { spawnSync } from 'node:child_process';

const STUB = path.join(ROOT, 'test', 'stub-claude.mjs');

test('a new version that reads the continued record passes and is remembered; the known one is not checked again', async () => {
  const { env } = tempHome();
  const dir = env.SAMLIFY_CONNECT_HOME;
  const e = { ...process.env, ...env, STUB_VERSION: '2.1.400' };
  assert.equal(checkOf('2.1.400', dir), 'unchecked');
  const r = await runCheck({ bin: STUB, env: e, dir });
  assert.deepEqual([r.version, r.state], ['2.1.400', 'good'], JSON.stringify(r));
  assert.ok(r.ms < 5000, `the check is quick: ${r.ms} ms`);
  assert.equal(checkOf('2.1.400', dir), 'good');
  assert.deepEqual(guardLines({ bin: STUB, env: e, dir }), []);
  assert.ok(KNOWN_GOOD.includes('2.1.334'));
  const known = await runCheck({ bin: STUB, env: { ...process.env, ...env }, dir });
  assert.deepEqual(known, { version: '2.1.334', state: 'good' }, 'known good: no check runs');
});

test('a version that does not read the boundary fails, stays failed for a day, and status says so', async () => {
  const { env } = tempHome();
  const dir = env.SAMLIFY_CONNECT_HOME;
  const e = { ...process.env, ...env, STUB_VERSION: '2.1.401', STUB_IGNORE_BOUNDARY: '1' };
  const r = await runCheck({ bin: STUB, env: e, dir });
  assert.equal(r.state, 'failed');
  assert.match(r.why, /not sent exactly once/);
  assert.equal(checkOf('2.1.401', dir), 'failed');
  const again = await runCheck({ bin: STUB, env: e, dir });
  assert.equal(again.ms, undefined, 'not checked again within the day');
  const s = await runBin(['status'], { ...env, SAMLIFY_CLAUDE_BIN: STUB, STUB_VERSION: '2.1.401' });
  assert.match(s.stdout, /\nClaude Code 2\.1\.401 did not pass Samlify's check, so Samlify works in a reduced way with this version\.\n$/);
  // A version never checked is not trusted either.
  assert.match(guardLines({ bin: STUB, env: { ...e, STUB_VERSION: '2.1.402' }, dir })[1], /^Claude Code 2\.1\.402 is checked the next time samlify starts\.$/);
  assert.equal(readCheck(dir).last.version, '2.1.401');
  assert.ok(!fs.existsSync(path.join(dir, 'claude-check.lock')));
});

// 4 Dec 2026: the editor (VS Code, Cursor) starts the check of its own claude too, in the background, and a start with
// an unchanged Claude Code starts no process for it at all.
test('the editor starts the check of its own claude in the background, once per Claude Code version', async () => {
  const { home, env } = tempHome();
  const dir = env.SAMLIFY_CONNECT_HOME;
  const bin = path.join(home, 'claude');
  fs.copyFileSync(STUB, bin);
  fs.chmodSync(bin, 0o755);
  const e = { ...process.env, ...env, STUB_VERSION: '2.1.410' };
  const t = Date.now();
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'samlify-ext.mjs'), bin, '--version'], { env: e, encoding: 'utf8' });
  assert.equal(r.stdout, '2.1.410 (Claude Code)\n');
  assert.ok(Date.now() - t < 3000, 'the editor never waits for the check');
  for (const end = Date.now() + 15000; checkOf('2.1.410', dir) !== 'good' && Date.now() < end;) await new Promise((ok) => setTimeout(ok, 100));
  assert.equal(checkOf('2.1.410', dir), 'good');
  assert.equal(checkDue({ bin, env: e, dir }), false, 'unchanged: no check, no process');
  assert.equal(checkDue({ bin: 'claude', env: { ...e, PATH: home }, dir }), false, 'the same file found on PATH');
  // An updated Claude Code is a changed file: checked again.
  fs.utimesSync(bin, new Date(), new Date(Date.now() + 5000));
  assert.equal(checkDue({ bin, env: e, dir }), true);
  // A version that failed less than a day ago is not checked again at every start.
  const e2 = { ...e, STUB_VERSION: '2.1.411', STUB_IGNORE_BOUNDARY: '1' };
  assert.equal((await runCheck({ bin, env: e2, dir })).state, 'failed');
  assert.equal(checkDue({ bin, env: e2, dir }), false);
  assert.equal(checkDue({ bin: path.join(home, 'none'), env: e, dir }), true);
});
