// Review of cloud/connect-note-local (REVIEW.md, 2 Dec 2026): the faults found and fixed.
//   F2 `saving` printed nothing at all when no save was counted, and could not tell "none" from "unreadable".
//   F3 a span of 0 turns or asks from the server put every turn and ask into the note (slice(-0)).
//   F4 a save whose request was older than the hook's wait still ended claude: the hook had given up and let the old
//      claude send the message, so it went to two sessions. Now a late or untimed request is refused, and a hidden
//      next claude that is not wanted after all ends unseen and gives the held keys back.
//   F5 (on the base too, screen.test.mjs failed 1 run in 5) only the keys after the LAST Enter went to the next claude:
//      a line typed and sent while the save was decided reached only the ending claude and was lost.
// node --test --test-concurrency=1 test/review-notes-r1.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome, writeSession, prompt, answer } from './helpers.mjs';
import { meterOf } from '../src/saving.mjs';
import { sessionNote } from '../src/notes.mjs';
import { WAIT, inTime, newRun } from '../src/pace.mjs';
import { runWrapped } from '../src/wrap.mjs';
import { Screen } from '../src/screen.mjs';

test('F2: saving says there was no save, and says it cannot count when the ledger cannot be read', () => {
  const { env } = tempHome();
  const none = meterOf({ env, dir: env.SAMLIFY_CONNECT_HOME });
  assert.equal(none.saves, 0);
  assert.match(none.lines[1], /^This week: nothing saved yet/);
  fs.mkdirSync(path.join(env.SAMLIFY_CONNECT_HOME, 'save-ledger.jsonl'), { recursive: true }); // there, but not a file it can read
  const bad = meterOf({ env, dir: env.SAMLIFY_CONNECT_HOME });
  assert.equal(bad.saves, null);
  assert.match(bad.lines[1], /^The saving could not be counted/);
});

test('F3: a span of 0 turns and 0 asks puts no turn and no ask in the note', () => {
  const { env } = tempHome();
  const t = Date.now() - 60_000;
  const lines = [];
  for (let i = 0; i < 5; i++) lines.push(prompt(`Question number ${i} about the Nordvik deploy`, t + i * 1000), answer(`Answer number ${i}`, t + i * 1000 + 500, `msg_${i}`));
  const { file, session } = writeSession(env, { lines });
  const none = sessionNote(file, { span: { asks: 0, turns: 0, chars: 8000 }, from: session });
  assert.doesNotMatch(none, /Question number|Answer number/);
  const one = sessionNote(file, { span: { asks: 1, turns: 1, chars: 8000 }, from: session });
  assert.match(one, /Question number 4/);
  assert.match(one, /Question number 3/);
  assert.doesNotMatch(one, /Question number 2/);
});

test('F4: inTime: only a request with its own time, younger than the hook waits', () => {
  const now = Date.now();
  assert.equal(inTime({ at: now - 100 }, now), true);
  assert.equal(inTime({ at: now - WAIT.verdict - 1 }, now), false);
  for (const at of [undefined, null, 'x', NaN, now + 5000, 1.5]) assert.equal(inTime({ at }, now), false, String(at));
  assert.equal(inTime(null, now), false);
});

test('F4: the command refuses a late request and leaves claude running', async () => {
  const { home, env } = tempHome();
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  fs.writeFileSync(path.join(env.CLAUDE_CONFIG_DIR, '.claude.json'), JSON.stringify({ projects: { [process.cwd()]: { hasTrustDialogAccepted: true } } }));
  const dir = newRun(path.join(home, 'runs'));
  const child = new EventEmitter();
  child.pid = process.pid;
  const killed = [];
  child.kill = (sig) => { killed.push(sig); return true; };
  const saves = [];
  const done = runWrapped({ bin: 'claude', args: [], env, dir, ledger: (e) => saves.push(e), spawnImpl: () => child, screenOf: () => null });
  const id = crypto.randomBytes(8).toString('hex');
  const verdict = path.join(dir, `verdict-${id}.json`);
  await new Promise((r) => setTimeout(r, 150));
  fs.writeFileSync(path.join(dir, 'request.json'), JSON.stringify({ id, at: Date.now() - WAIT.verdict - 500, pid: process.pid, prompt: 'go on with the deploy please', note: 'a note', from: crypto.randomUUID(), turns: 5, wasPassed: false, minTurns: 2 }));
  for (const end = Date.now() + 3000; !fs.existsSync(verdict) && Date.now() < end;) await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(JSON.parse(fs.readFileSync(verdict, 'utf8')), { saved: false });
  assert.deepEqual(killed, []);
  assert.deepEqual(saves, []);
  child.emit('exit', 0, null);
  assert.equal(await done, 0);
});

test('F4: an abandoned hidden claude ends, and the keys held for it go to the claude still shown', () => {
  const written = [];
  const shown = { write: (d) => written.push(Buffer.from(d).toString()) };
  const hidden = { killed: null, detached: false, detach() { this.detached = true; }, kill(sig) { this.killed = sig; } };
  const screen = new Screen({ python: null, input: new EventEmitter(), output: new EventEmitter() });
  Object.assign(screen, { shown, waiting: hidden, holding: true, keys: ['ab', Buffer.from('c')] });
  screen.abandon(hidden);
  assert.deepEqual(written, ['abc']);
  assert.equal(screen.waiting, null);
  assert.equal(screen.holding, false);
  assert.equal(hidden.detached, true);
  assert.equal(hidden.killed, 'SIGTERM');
  screen.onKey('d');
  assert.deepEqual(written, ['abc', 'd']);
});

test('F5: a save holds every key after the Enter that sent the passed message, a sent line too; a paste does not cut', () => {
  const screen = new Screen({ python: null, input: new EventEmitter(), output: new EventEmitter() });
  const real = Date.now;
  const t0 = real();
  try {
    for (const [dt, keys] of [[0, 'the passed message\r'], [40, 'a line sent meanwhile\r'], [60, '\x1b[200~pasted\rtext\x1b[201~'], [70, 'and half a line']]) {
      Date.now = () => t0 + dt;
      screen.track(Buffer.from(keys));
    }
  } finally { Date.now = real; }
  assert.equal(Buffer.concat(screen.afterSent(t0 + 10)).toString(), 'a line sent meanwhile\r\x1b[200~pasted\rtext\x1b[201~and half a line');
  assert.equal(Buffer.concat(screen.afterSent(undefined)).toString(), '\x1b[200~pasted\rtext\x1b[201~and half a line', 'no time: after the last Enter, as before');
  assert.equal(Buffer.concat(screen.afterSent(t0 - 10)).toString(), '\x1b[200~pasted\rtext\x1b[201~and half a line', 'no Enter before the time: after the last Enter');
});
