// After the paste, setup goes straight into Claude Code in the same terminal (William, 2 Dec 2026), and the first session
// gets one line that Samlify is on. Needs a real terminal, so it runs inside a Python pty. Without a terminal setup
// only says to open a new window (setup.test.mjs). node --test test/setup-start.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startServer, tempHome, CODE, BIN } from './helpers.mjs';
import os from 'node:os';
import { configDir } from '../src/device.mjs';
import { MENUBAR_ASK, MENUBAR_LATER, menubarChoice, menubarOut } from '../src/menubar.mjs';

// 7 Dec 2026: once the menu bar app's hash was pinned, setup on a Mac asked "Show Samlify in the menu bar?" and this
// test, which never typed anything, waited 30 s and was killed. The question is real, so the test answers it: no (yes
// would download the app from samlify.com), and checks that no is kept and setup goes on into Claude Code.
const asksMenubar = process.platform === 'darwin' && menubarOut() && parseInt(os.release()) >= 22;

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.close(); });

test('in a terminal, setup starts Claude Code once and leaves the one-time line', { skip: process.platform === 'win32' }, async () => {
  const t = tempHome();
  const log = path.join(t.home, 'claude-args.log');
  const bin = path.join(t.home, 'fake-claude.sh');
  fs.writeFileSync(bin, `#!/bin/sh\nprintf '[%s]\\n' "$*" >> "${log}"\n`, { mode: 0o755 });
  const env = { ...process.env, ...t.env, SAMLIFY_CLAUDE_BIN: bin, CI: '' };
  // Async: the fake server lives in this process and must keep answering.
  const r = await new Promise((resolve) => {
    const child = spawn('python3', ['-c', 'import pty,sys; sys.exit(pty.spawn(sys.argv[1:]) >> 8)', process.execPath, BIN, 'setup', CODE, '--engine', srv.url], { env });
    let stdout = '', answered = false;
    child.stdout.on('data', (c) => {
      stdout += c;
      if (!answered && stdout.includes(MENUBAR_ASK.split('\n')[1].trim())) { answered = true; child.stdin.write('n\n'); }
    });
    child.stderr.on('data', (c) => { stdout += c; });
    const timer = setTimeout(() => child.kill(), 30000);
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr: '' }); });
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  if (process.env.SHOW) console.log(JSON.stringify(r.stdout.split("\r").slice(-4)));
  assert.match(r.stdout, /100%/);
  assert.doesNotMatch(r.stdout, /library|bibliotek|Open a new terminal window|parts of your history/);
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.ok(calls.some((c) => c.startsWith('[mcp ')), calls.join('\n'));
  assert.ok(calls.some((c) => !c.startsWith('[mcp ')), 'Claude Code itself was started: ' + calls.join('\n'));
  assert.ok(fs.existsSync(path.join(configDir(t.env), 'welcome')));
  // Asked once on a Mac once the app is out, never elsewhere; the no is kept.
  assert.equal(r.stdout.split(MENUBAR_ASK.split('\n')[1].trim()).length - 1, asksMenubar ? 1 : 0, r.stdout);
  assert.equal(menubarChoice(t.env), asksMenubar ? false : null);
  if (asksMenubar) assert.ok(r.stdout.includes(MENUBAR_LATER.split(':')[0]), r.stdout);
});
