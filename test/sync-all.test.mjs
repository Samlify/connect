// setup starts `sync --all` in the background: it takes the whole history into the library on this computer, one
// writer at a time, and sends none of it. node --test test/sync-all.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, tempHome, writeSession, prompt, runBin, CODE } from './helpers.mjs';
import { configDir } from '../src/device.mjs';
import { searchLibrary } from '../src/library.mjs';

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.close(); });

test('sync --all takes in more than one round, then lets go of its lock; a second writer steps aside; nothing is sent', async () => {
  const t = tempHome();
  const env = { ...t.env, SAMLIFY_SYNC_GAP_MS: '0', SAMLIFY_AUTOUPDATE: '0' };
  assert.equal((await runBin(['setup', CODE, '--engine', srv.url, '--no-claude'], env)).status, 0);
  const lines = [];
  for (let i = 0; i < 2950; i++) lines.push(prompt(`Question kq${i}z about the staging database move.`, Date.now() - 3600_000 + i));
  writeSession(env, { lines });
  const lock = path.join(configDir(env), 'sync.lock');
  const opts = { env, dir: env.SAMLIFY_CONNECT_HOME };
  fs.mkdirSync(lock);
  assert.equal((await runBin(['sync', '--all'], env)).status, 0);
  assert.deepEqual(searchLibrary('kq2949z staging', opts), [], 'a held lock: this writer steps aside');
  fs.rmSync(lock, { recursive: true });
  const at = srv.calls.length;
  const r = await runBin(['sync', '--all'], env);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(lock));
  for (const i of [0, 1999, 2000, 2949]) assert.equal(searchLibrary(`kq${i}z staging`, opts).length, 1, `question ${i}`);
  assert.equal(srv.history.length, 0);
  assert.doesNotMatch(JSON.stringify(srv.calls.slice(at)), /Question|staging|kq\d/, 'nothing of the history was sent');
});
