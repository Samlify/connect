// `samlify-connect sent` (src/sent.mjs, 3 December 2026): every request this computer sends Samlify is written to a
// local log first, exactly the body that goes out and nothing else, and no log line means no request. The whole path,
// from setup through a session that saves to the background calls, runs with every node process spied on
// (test/net-spy.mjs); what the spy saw leave for Samlify must equal the log, request for request.
// node --test --test-concurrency=1 test/sent.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, tempHome, pairedHome, writeSession, prompt, answer, runBin, ROOT } from './helpers.mjs';
import { addHooks } from '../src/install.mjs';
import { noteSent, readSent, sentLines, SENT_CAP } from '../src/sent.mjs';
import { createEngine } from '../src/engine.mjs';
import { loadDevice } from '../src/device.mjs';
import { checkOnce, newerCopy } from '../src/update.mjs';

const SAMLIFY = path.join(ROOT, 'bin', 'samlify.mjs');
const STUB = path.join(ROOT, 'test', 'stub-claude.mjs');
const SPY = path.join(ROOT, 'test', 'net-spy.mjs');
const until = async (f, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-sent-'));

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.close(); });

test('the log holds exactly the address and body, only this user can read it, and it stays small', () => {
  const dir = path.join(tmp(), 'connect');
  const body = JSON.stringify({ session: { size: 182340, start: 41200, turns: 12, continued: false } });
  noteSent('https://samlify.com/account/api/connect/save', body, dir);
  noteSent('https://samlify.com/connect/latest.json', null, dir);
  const [a, b] = readSent(dir);
  assert.deepEqual(Object.keys(a).sort(), ['at', 'body', 'url']);
  assert.equal(a.body, body, 'the very string that was sent');
  assert.equal(b.body, null);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(dir, 'sent.log')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  }
  // Over the cap the file moves aside once; the newest two files are read, so the latest line is never lost.
  for (let i = 0; i < 1200; i++) noteSent('https://samlify.com/account/api/connect/plan', JSON.stringify({ i }), dir);
  const all = readSent(dir);
  assert.equal(JSON.parse(all.at(-1).body).i, 1199);
  assert.ok(fs.statSync(path.join(dir, 'sent.log')).size <= SENT_CAP + 200 && fs.statSync(path.join(dir, 'sent.1.log')).size <= SENT_CAP + 200);
  assert.ok(fs.readdirSync(dir).every((f) => ['sent.log', 'sent.1.log'].includes(f)), 'two files, no more');
});

test('a log that cannot be written stops the request: nothing is fetched (engine, update check, setup)', async () => {
  // sent.log as a link to elsewhere, and as a folder: both refused before any fetch.
  for (const spoil of [(d) => fs.symlinkSync(path.join(d, 'elsewhere'), path.join(d, 'sent.log')), (d) => fs.mkdirSync(path.join(d, 'sent.log'))]) {
    const home = await pairedHome(srv);
    const dir = home.env.SAMLIFY_CONNECT_HOME;
    spoil(dir);
    let fetched = 0;
    const engine = createEngine({ device: loadDevice(dir), logDir: dir, fetchImpl: async () => { fetched++; return new Response('{}'); } });
    await assert.rejects(engine.post('/account/api/connect/plan', {}), /could not write its log of what it sends, so nothing was sent/);
    fs.mkdirSync(path.join(dir, 'app', '0.3.0'), { recursive: true });
    assert.equal(await checkOnce({ dir, root: path.join(dir, 'app', '0.3.0'), version: '0.3.0', base: 'http://127.0.0.1:9', env: {}, fetchImpl: async () => { fetched++; return new Response('{}'); } }), 'offline');
    assert.equal(await newerCopy({ version: '0.3.0', tmpRoot: tmp(), base: 'http://127.0.0.1:9', env: {}, dir, fetchImpl: async () => { fetched++; return new Response('{}'); } }), null);
    assert.equal(fetched, 0, 'nothing went out');
    assert.equal(fs.existsSync(path.join(dir, 'elsewhere')), false, 'the link was not followed');
  }
  // Setup: no log, no pairing call.
  const t = tempHome();
  fs.mkdirSync(path.join(t.env.SAMLIFY_CONNECT_HOME, 'sent.log'), { recursive: true });
  const at = srv.calls.length;
  const r = await runBin(['setup', 'ABCD-EFGH', '--engine', srv.url, '--no-claude'], { ...t.env, SAMLIFY_AUTOUPDATE: '0' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /could not write its log of what it sends, so nothing was sent/);
  assert.equal(srv.calls.length, at, 'the server heard nothing');
});

test('every send path writes the log, and the log equals what the spy saw leave for Samlify', async () => {
  srv.confirmed = false; srv.sessionMode = 'ok'; srv.sessionMs = undefined;
  const at0 = srv.calls.length;
  const t = tempHome();
  const spyLog = path.join(t.home, 'spy.jsonl');
  const browser = path.join(t.home, 'fake-open.sh');
  fs.writeFileSync(browser, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const work = fs.realpathSync(fs.mkdtempSync(path.join(t.home, 'work-')));
  const env = { ...t.env, NODE_OPTIONS: `--import=${SPY}`, SPY_LOG: spyLog, SAMLIFY_BROWSER: browser, SAMLIFY_CLAUDE_BIN: STUB, STUB_LOG: path.join(t.home, 'stub.log'),
    SAMLIFY_UPDATE_URL: `${srv.url}/connect`, SAMLIFY_SYNC_GAP_MS: '0', SAMLIFY_AUTOUPDATE: '0' };

  // 1. Setup without a code: the sign-in session, its polls, the pairing and the setup event.
  const setup = runBin(['setup', '--engine', srv.url, '--no-claude'], env);
  assert.ok(await until(() => srv.calls.some((c) => c.path === '/account/api/connect/session/poll')));
  srv.confirmed = true;
  const s = await setup;
  assert.equal(s.status, 0, s.stderr + s.stdout);

  // 2. A session under `samlify` that saves: the save call at each prompt.
  addHooks({ binPath: path.join(ROOT, 'bin', 'samlify-connect.mjs'), file: path.join(env.CLAUDE_CONFIG_DIR, 'settings.json') });
  fs.writeFileSync(path.join(env.CLAUDE_CONFIG_DIR, '.claude.json'), JSON.stringify({ projects: { [work]: { hasTrustDialogAccepted: true } } }));
  const now = Date.now();
  writeSession(env, { lines: [prompt('An earlier question.', now - 3600_000), answer('An earlier answer.', now - 3600_000 + 1000, 'msg_e1')] });
  srv.save = (x) => (x.turns >= 2 ? { now: true, minTurns: 2, span: { asks: 3, turns: 2, chars: 6000 } } : { now: false });
  const child = spawn(process.execPath, [SAMLIFY], { cwd: work, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', () => {});
  const exit = new Promise((r) => child.on('exit', r));
  for (const line of ['First message.', 'Second message, this one saves.', 'After the save.']) {
    child.stdin.write(line + '\n');
    assert.ok(await until(() => new RegExp(`> ${line.replace(/[.,]/g, '\\$&')}\\n[^>][^\\n]*\\n`).test(out)), out);
  }
  child.stdin.end();
  assert.equal(await exit, 0);
  srv.save = () => ({ now: false });

  // 3. The background calls: the active ping and the plan check, the saving and the limits from the sync, and the
  // update check, as their commands run them.
  // The plan note from the pairing is made old, so the ping asks about the plan too.
  const state = path.join(env.SAMLIFY_CONNECT_HOME, 'usage.json');
  fs.writeFileSync(state, JSON.stringify({ ...JSON.parse(fs.readFileSync(state, 'utf8')), accessAt: 0 }));
  assert.equal((await runBin(['ping'], env)).status, 0);
  assert.equal((await runBin(['sync', '--all'], env)).status, 0);
  // Detached children finish on their own.
  for (let quiet = 0, size = -1; quiet < 15; await new Promise((r) => setTimeout(r, 200))) {
    const n = fs.existsSync(spyLog) ? fs.statSync(spyLog).size : 0;
    quiet = n === size ? quiet + 1 : 0;
    size = n;
  }
  // The update check in this process: the spy is not loaded here, so its fetch is recorded by hand.
  const dir = env.SAMLIFY_CONNECT_HOME;
  fs.mkdirSync(path.join(dir, 'app', '0.3.0'), { recursive: true });
  const updates = [];
  await checkOnce({ dir, root: path.join(dir, 'app', '0.3.0'), version: '0.3.0', base: `${srv.url}/connect`, env: {}, fetchImpl: (url, o) => { updates.push({ url, body: o?.body ?? null }); return fetch(url, o); } });
  assert.deepEqual(updates, [{ url: `${srv.url}/connect/latest.json`, body: null }]);

  // What left for Samlify, by every process, against the log: the same requests, the same bodies, byte for byte.
  const spied = fs.readFileSync(spyLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.kind === 'fetch' && x.url.startsWith(srv.url))
    .map((x) => ({ url: x.url, body: x.method === 'GET' ? null : x.body }));
  const logged = readSent(dir).map((e) => ({ url: e.url, body: e.body }));
  const key = (x) => JSON.stringify([x.url, x.body]);
  assert.deepEqual(logged.map(key).sort(), [...spied, ...updates].map(key).sort(), 'the log is exactly what was sent');
  // And every way of sending was used, so none of them is left out of this check.
  const routes = new Set(logged.map((e) => new URL(e.url).pathname));
  for (const r of ['/account/api/connect/session', '/account/api/connect/session/poll', '/account/api/connect/pair', '/account/api/connect/usage', '/account/api/connect/save', '/account/api/connect/plan', '/connect/latest.json']) assert.ok(routes.has(r), r);
  assert.deepEqual([...new Set(logged.filter((e) => e.url.endsWith('/usage')).map((e) => JSON.parse(e.body).event))].sort(), ['active', 'saving', 'setup']);
  // Nothing in what is sent names how the saving works: every address and every field name is neutral (3 December
  // 2026, the bodies are shown by `sent` and the code is public).
  const names = (v, out = []) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); names(x, out); } return out; };
  const said = [...logged.map((e) => new URL(e.url).pathname), ...logged.flatMap((e) => (e.body ? names(JSON.parse(e.body)) : []))].join(' ');
  // Every name is one of these, so a new one has to be added here, where it is read.
  const NEUTRAL = new Set(['account', 'api', 'connect', 'session', 'poll', 'pair', 'usage', 'save', 'plan', 'latest.json', 'secret', 'code', 'deviceKey',
    'name', 'event', 'client', 'os', 'sessions', 'messages', 'claude', 'used', 'without', 'measured', 'saves', 'day_used', 'day_without', 'day_measured',
    'day_saves', 'times', 'size', 'start', 'turns', 'continued']);
  for (const w of said.split(/[\s/]+/).filter(Boolean)) assert.ok(NEUTRAL.has(w), `a name not on the neutral list: ${w}`);
  assert.match(said, /\bwithout\b.*\bsaves\b/, 'the saving report was among them');
  // The server's own count agrees: no request reached it without a line.
  assert.equal(srv.calls.slice(at0).length, logged.length);

  // 4. What the person sees.
  const shown = await runBin(['sent'], { ...t.env, SAMLIFY_AUTOUPDATE: '0' });
  assert.equal(shown.status, 0);
  assert.match(shown.stdout, /^Sent to Samlify from this computer, oldest first:/);
  assert.match(shown.stdout, /Sign-in done\? \(\d+ times\)\n  to http:\/\/127\.0\.0\.1:\d+\/account\/api\/connect\/session\/poll\n  pair "/);
  assert.match(shown.stdout, /Save decision\n  to [^\n]+\/save\n  session\.size \d+\n  session\.start \d+\n  session\.turns \d+\n  session\.continued (true|false)\n/);
  assert.match(shown.stdout, /Is the plan active\?\n  to [^\n]+\/plan\n  \(empty body\)/);
  assert.match(shown.stdout, /Update check\n  to [^\n]+\/latest\.json\n  \(no body\)/);
  assert.match(shown.stdout, /Connect this computer\n  to [^\n]+\/pair\n  code "ABCD-EFGH"\n  deviceKey "[^"]+"\n  name "/);
  console.log(`MEASURE sent: ${logged.length} requests logged, ${spied.length + updates.length} seen leaving\n${shown.stdout}`);
});

test('sentLines: nothing yet, the same request in a row shows once, and --all shows what the short list leaves out', () => {
  assert.deepEqual(sentLines([]), ['Nothing sent to Samlify yet.']);
  const e = (i, url = 'https://samlify.com/account/api/connect/plan', body = '{}') => ({ at: Date.UTC(2026, 11, 3, 9, 0, i), url, body });
  const many = [e(0), e(1), e(2), ...Array.from({ length: 50 }, (_, i) => e(3 + i, 'https://samlify.com/account/api/connect/usage', JSON.stringify({ event: 'active', client: '0.5.0', sessions: 1, messages: i })))];
  const short = sentLines(many).join('\n');
  assert.match(short, /\(the newest 40; all: sent --all\)/);
  assert.doesNotMatch(short, /Is the plan active/);
  const full = sentLines(many, { all: true }).join('\n');
  assert.match(full, /Is the plan active\? \(3 times\)/);
  assert.match(full, /Usage numbers\n  to https:\/\/samlify\.com\/account\/api\/connect\/usage\n  event "active"\n  client "0\.5\.0"\n  sessions 1\n  messages 0\n/);
  assert.ok(!full.includes(String.fromCharCode(0x2014)), 'no long dash');
});
