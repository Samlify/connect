// The Claude Code update guard (src/guard.mjs) with the STUB claude (test/stub-claude.mjs, no model): a version whose
// resume reads the summary boundary passes and is remembered; one that does not (STUB_IGNORE_BOUNDARY) fails, is
// remembered as failed, and status says so in one sentence; the version shipped as known good needs no check.
// node --test --test-concurrency=1 test/guard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome, ROOT, runBin } from './helpers.mjs';
import { runCheck, checkOf, guardLines, KNOWN_GOOD, readCheck } from '../src/guard.mjs';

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
