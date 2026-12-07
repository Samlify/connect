// When Samlify's server cannot be reached (closed, or taking connections and never answering): `samlify` with a STUB
// claude (test/stub-claude.mjs, no model) still answers every message in one plain session, history recall on this
// computer still works, nothing waits longer than the short timeouts, one plain line says so once (and once when it is
// back), and after two misses in a row the next prompts do not wait at all. The session end's sync is bounded too, and the MCP recall tool still answers.
// node --test --test-concurrency=1 test/offline.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, pairedHome, runBin, writeSession, mcpClient, prompt, ROOT } from './helpers.mjs';
import { addHooks } from '../src/install.mjs';
import { updateLibrary } from '../src/library.mjs';
import { OFFLINE_LINE, BACK_LINE } from '../src/hook.mjs';

const SAMLIFY = path.join(ROOT, 'bin', 'samlify.mjs');
const STUB = path.join(ROOT, 'test', 'stub-claude.mjs');
let srv;
before(async () => { srv = await startServer(); srv.save = () => ({ now: true, minTurns: 1, span: { asks: 3, turns: 2, chars: 6000 } }); });
after(async () => { await srv.close(); });

// A connected home whose library knows which file the login fix changed; `engine` is where the device sends.
async function home(engine) {
  const h = await pairedHome(srv);
  const dev = path.join(h.env.SAMLIFY_CONNECT_HOME, 'device.json');
  fs.writeFileSync(dev, JSON.stringify({ ...JSON.parse(fs.readFileSync(dev, 'utf8')), engine }), { mode: 0o600 });
  addHooks({ binPath: path.join(ROOT, 'bin', 'samlify-connect.mjs'), file: path.join(h.env.CLAUDE_CONFIG_DIR, 'settings.json') });
  writeSession(h.env, { lines: [prompt('We fixed the login bug in src/auth/session.js yesterday, the token check was wrong.', Date.now() - 86_400_000)] });
  updateLibrary({ env: h.env, dir: h.env.SAMLIFY_CONNECT_HOME });
  return h;
}

async function session(h, lines) {
  const work = fs.realpathSync(fs.mkdtempSync(path.join(h.home, 'work-')));
  fs.writeFileSync(path.join(h.env.CLAUDE_CONFIG_DIR, '.claude.json'), JSON.stringify({ projects: { [work]: { hasTrustDialogAccepted: true } } }));
  const log = path.join(h.home, 'stub.log'), shown = path.join(h.home, 'shown.log');
  fs.rmSync(shown, { force: true });
  const child = spawn(process.execPath, [SAMLIFY], { cwd: work, env: { ...process.env, ...h.env, SAMLIFY_CLAUDE_BIN: STUB, STUB_LOG: log, STUB_SHOWN: shown }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const exit = new Promise((r) => child.on('exit', (code) => r(code)));
  const times = [];
  for (const line of lines) {
    const t = Date.now();
    child.stdin.write(line + '\n');
    const re = new RegExp(`> ${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n[^>][^\\n]*\\n`);
    for (const end = Date.now() + 15000; !re.test(out); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error(`no answer to ${line}:\n${out}\n${err}`);
    times.push(Date.now() - t);
  }
  const t = Date.now();
  child.stdin.end();
  const code = await exit;
  const said = fs.existsSync(shown) ? fs.readFileSync(shown, 'utf8').trim().split('\n') : [];
  return { code, out, err, times, said, closeMs: Date.now() - t, launches: fs.readFileSync(log, 'utf8').trim().split('\n').length };
}

const LINES = ['first message of the quiet day', 'second message of the quiet day', 'Which file did we change for the login bug?'];

for (const [name, engine] of [['closed', async () => 'http://127.0.0.1:9'], ['taking connections and never answering', async () => { srv.mode = 'hang'; return srv.url; }]]) {
  test(`the server ${name}: plain Claude Code with recall, no waits past the timeouts, nothing printed`, async () => {
    const h = await home(await engine());
    try {
      const r = await session(h, LINES);
      assert.equal(r.code, 0);
      assert.equal(r.launches, 1, 'one session: no save without the server');
      assert.match(r.out, /> Which file did we change for the login bug\?\nsrc\/auth\/session\.js\n/, 'recall on this computer answered it');
      assert.doesNotMatch(r.out + r.err, /Samlify|could not|reach/i);
      // Said once, in one line, at the second miss in a row; the next session says nothing more about it.
      assert.deepEqual(r.said.filter((l) => /Samlify/.test(l)), [OFFLINE_LINE]);
      assert.deepEqual((await session(h, ['one more quiet message'])).said.filter((l) => /Samlify/.test(l)), []);
      // Two prompts at most wait for the save decision's 2.5 s timeout; after two misses in a row the next ones do not ask.
      const t = [...r.times].sort((a, b) => b - a);
      assert.ok(t[0] < 5000 && t[1] < 5000 && t[2] < 1500, `${r.times} ms`);
      assert.ok(fs.existsSync(path.join(h.env.SAMLIFY_CONNECT_HOME, 'offline')));
      // The session end's sync: the library still updates, and the reports wait for a later sync.
      assert.ok(r.closeMs < 8000, `closing took ${r.closeMs} ms`);
      const s = await runBin(['sync'], { ...h.env });
      assert.equal(s.status, 0);
      assert.equal(s.stdout + s.stderr, '');
      const m = mcpClient(h.env);
      assert.match((await m.call('recall', { query: 'which file had the login bug fix' })).content[0].text, /src\/auth\/session\.js/);
      await m.close();
    } finally { srv.mode = 'ok'; }
  });
}

test('once the server answers again the mark goes and the save decision is asked again', async () => {
  const h = await home(srv.url);
  fs.writeFileSync(path.join(h.env.SAMLIFY_CONNECT_HOME, 'offline'), '2');
  fs.utimesSync(path.join(h.env.SAMLIFY_CONNECT_HOME, 'offline'), new Date(Date.now() - 600_000), new Date(Date.now() - 600_000));
  fs.writeFileSync(path.join(h.env.SAMLIFY_CONNECT_HOME, 'offline-told'), '');
  const before = srv.calls.filter((c) => c.path === '/account/api/connect/save').length;
  // The first answer here is a save, which says nothing more; the line comes with the next answered message, once.
  const r = await session(h, ['first message with Samlify back', 'second message with Samlify back', 'third message with Samlify back', 'fourth message with Samlify back']);
  assert.deepEqual(r.said.filter((l) => /Samlify/.test(l)), [BACK_LINE], 'said once that it is back');
  assert.ok(!fs.existsSync(path.join(h.env.SAMLIFY_CONNECT_HOME, 'offline-told')));
  assert.ok(srv.calls.filter((c) => c.path === '/account/api/connect/save').length > before, 'asked again');
  assert.ok(!fs.existsSync(path.join(h.env.SAMLIFY_CONNECT_HOME, 'offline')));
});

// 4 Dec 2026 benchmark: one save answer cut at 2.5 s (a slow answer, not an outage) paused save decisions for 5 minutes,
// about ten turns of a 40-turn session. One miss now only counts; the second in a row pauses.
test('one slow answer does not pause the save decision; two in a row do; an answer clears the count', async () => {
  const { isOffline, noteReach } = await import('../src/hook.mjs');
  const dir = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'offline-count-'));
  try {
    assert.equal(isOffline(dir), false);
    noteReach(dir, false);
    assert.equal(isOffline(dir), false, 'one miss: still asked');
    noteReach(dir, true);
    noteReach(dir, false);
    assert.equal(isOffline(dir), false, 'an answer in between starts the count again');
    noteReach(dir, false);
    assert.equal(isOffline(dir), true, 'two in a row: paused');
    const f = path.join(dir, 'offline');
    fs.utimesSync(f, new Date(Date.now() - 600_000), new Date(Date.now() - 600_000));
    assert.equal(isOffline(dir), false, 'after 5 minutes: asked again');
    fs.writeFileSync(f, 'garbled');
    assert.equal(isOffline(dir), true, 'a mark it cannot read pauses (fails closed toward not waiting)');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a server error after a miss is not announced as back', async () => {
  const h = await home(srv.url);
  fs.writeFileSync(path.join(h.env.SAMLIFY_CONNECT_HOME, 'offline'), '2');
  fs.utimesSync(path.join(h.env.SAMLIFY_CONNECT_HOME, 'offline'), new Date(Date.now() - 600_000), new Date(Date.now() - 600_000));
  fs.writeFileSync(path.join(h.env.SAMLIFY_CONNECT_HOME, 'offline-told'), '');
  srv.mode = 'error';
  try {
    const r = await session(h, ['first message while the server fails', 'second message while the server fails']);
    assert.ok(!r.said.includes(BACK_LINE), 'never told it saves as usual');
    assert.ok(fs.existsSync(path.join(h.env.SAMLIFY_CONNECT_HOME, 'offline-told')), 'still owed the back line');
  } finally { srv.mode = 'ok'; }
});

