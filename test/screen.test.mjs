// The screen layer (src/screen.mjs) with the STUB claude, under a real outer terminal (e2e/pty-drive.py): at a save
// the ending claude's output never reaches the screen, the next claude is shown without waiting for the ending one,
// keys typed during the swap reach the next claude, and without a working python3 samlify still runs and saves.
// node --test --test-concurrency=1 test/screen.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, pairedHome, ROOT } from './helpers.mjs';
import { addHooks } from '../src/install.mjs';
import { findPython, Modes } from '../src/screen.mjs';

const PY = findPython();
const SAMLIFY = path.join(ROOT, 'bin', 'samlify.mjs');
const STUB = path.join(ROOT, 'test', 'stub-claude.mjs');
let srv;
before(async () => { srv = await startServer(); srv.save = (s) => (s.turns >= 2 ? { now: true, minTurns: 2, span: { asks: 3, turns: 2, chars: 6000 } } : { now: false }); });
after(async () => { await srv.close(); });

// One samlify run under an outer pseudo terminal; returns the bytes it drew with their times, and the launches.
async function drive({ env = {}, steps }) {
  const home = await pairedHome(srv);
  addHooks({ binPath: path.join(ROOT, 'bin', 'samlify-connect.mjs'), file: path.join(home.env.CLAUDE_CONFIG_DIR, 'settings.json') });
  const work = fs.realpathSync(fs.mkdtempSync(path.join(home.home, 'work-')));
  fs.writeFileSync(path.join(home.env.CLAUDE_CONFIG_DIR, '.claude.json'), JSON.stringify({ projects: { [work]: { hasTrustDialogAccepted: true } } }));
  const log = path.join(home.home, 'stub.log');
  const out = path.join(home.home, 'drive.json');
  const e = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(CLAUDE|SAMLIFY)/.test(k)) e[k] = v;
  Object.assign(e, home.env, { SAMLIFY_CLAUDE_BIN: STUB, STUB_LOG: log, TERM: 'xterm-256color' }, env);
  const plan = path.join(home.home, 'plan.json');
  fs.writeFileSync(plan, JSON.stringify({ argv: [process.execPath, SAMLIFY], env: e, cwd: work, rows: 30, cols: 100, out, steps }));
  await new Promise((r) => spawn(PY, ['-I', path.join(ROOT, 'e2e', 'pty-drive.py'), plan], { stdio: 'inherit' }).on('exit', r));
  const res = JSON.parse(fs.readFileSync(out, 'utf8'));
  let text = '';
  const at = [];
  for (const [t, b] of res.chunks) { text += Buffer.from(b, 'base64').toString('utf8'); at.push([t, text.length]); }
  const when = (s) => { const i = text.indexOf(s); return i < 0 ? null : at.find(([, n]) => n > i)[0]; };
  const mark = (name) => res.marks.find((m) => m[1] === name)?.[0];
  const launches = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const records = () => { const p = path.join(home.env.CLAUDE_CONFIG_DIR, 'projects'); return fs.readdirSync(p).flatMap((d) => fs.readdirSync(path.join(p, d)).map((n) => fs.readFileSync(path.join(p, d, n), 'utf8'))); };
  return { text, when, mark, launches, records, marks: res.marks };
}

const SAVE = 'third message, this one saves';
const steps = (extra = []) => [
  { sleep: 0.6 },
  { send: 'first message of the screen test\r' }, { wait: 'Noted: first message', raw: true, timeout: 15 },
  { send: 'second message of the screen test\r' }, { wait: 'Noted: second message', raw: true, timeout: 15 },
  { mark: 'enter' }, { send: `${SAVE}\r`, gap: 0 },
  ...extra,
  { wait: 'Noted: third message, this one saves', raw: true, timeout: 15, must: false },
  { sleep: 2.5 }, { mark: 'end' },
];

test('a save under the screen layer: the ending claude never shows, the next one is not waited for, keys typed meanwhile reach it', { skip: !PY && 'no python3' }, async () => {
  const r = await drive({
    env: { STUB_END_TEXT: 'OLD-SESSION-ENDING', STUB_SLOW_TERM: '2000' },
    steps: steps([{ sleep: 0.05 }, { send: 'typed during the swap\r', gap: 0.005 }, { wait: 'Noted: typed during the swap', raw: true, timeout: 10, must: false }]),
  });
  assert.equal(r.launches.length, 2, 'one save');
  assert.equal(r.launches[1].argv[0], '--resume');
  // The ending claude prints its line when asked to end (as Claude Code prints "Resume this session"): it never shows.
  // The one line that shows is the next claude's own, when the test ends it.
  const ended = [...r.text.matchAll(/OLD-SESSION-ENDING (\S+)/g)].map((m) => m[1]);
  assert.deepEqual(ended, [r.launches[1].argv[1]], 'nothing the ending claude wrote after the save began reaches the screen');
  // The next claude answered the passed message long before the ending one could end (it takes 2 s here).
  const answeredAt = r.when(`Noted: ${SAVE}`);
  assert.ok(answeredAt && answeredAt - r.mark('enter') < 1.9, `answered ${(answeredAt - r.mark('enter')).toFixed(2)} s after Enter, before the ending claude ended`);
  // The keys typed during the swap reached the next claude, which wrote them in its own record.
  const next = r.records().find((t) => t.includes(r.launches[1].argv[1]) && t.includes('"samlifyCopy"'));
  assert.ok(next && next.includes('typed during the swap'), 'the typed line is in the next session');
});

test('without a working python3 samlify still runs claude and saves, as before', { skip: !PY && 'no python3' }, async () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-nopy-'));
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  fs.writeFileSync(path.join(bin, 'python3'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const r = await drive({ env: { PATH: `${bin}:/usr/bin:/bin` }, steps: steps() });
  assert.equal(r.launches.length, 2, 'it saved');
  assert.match(r.text, /Noted: third message, this one saves/, 'and the next session answered');
});

// Claude Code stops itself on Ctrl+Z. Under the layer it must be able to stop (not in an orphaned process group, where
// the stop is dropped) and must be continued: here there is no shell, so samlify's own stop is dropped and it goes on.
test('a claude that stops itself (Ctrl+Z) is continued and answers again', { skip: !PY && 'no python3' }, async () => {
  const r = await drive({ steps: [{ sleep: 0.6 }, { send: 'please suspend yourself now\r' }, { wait: 'back after the stop', raw: true, timeout: 10, must: false }, { send: 'a message after the stop\r' }, { wait: 'Noted: a message after the stop', raw: true, timeout: 10, must: false }] });
  assert.match(r.text, /back after the stop[\s\S]*Noted: a message after the stop/);
});

test('the terminal is given back as it was: whatever is still switched on is switched off, a cut sequence is ended', () => {
  const m = new Modes();
  m.feed(Buffer.from('\x1b[?1049h\x1b[?2004h\x1b[>1u\x1b[?25l text \x1b[?2004l\x1b[3'));
  assert.equal(m.clean, false);
  assert.equal(m.restore(), '\x18\x1b[?1049l\x1b[?25h\x1b[<u');
  m.feed(Buffer.from('8;5;1m'));
  assert.equal(m.clean, true);
  m.feed(Buffer.from([0xe2, 0x94]));
  assert.equal(m.clean, false, 'half a character');
});
