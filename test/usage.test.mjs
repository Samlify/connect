// The usage numbers (src/usage.mjs): setup, the active ping and the saving go to the server signed, as named numbers and
// versions only, never a prompt, an answer, a path or a name, and each at most as often as it says.
// node --test test/usage.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, tempHome, pairedHome, writeSession, prompt, answer, runBin, CODE, ROOT } from './helpers.mjs';
import { configDir } from '../src/device.mjs';
import { setupPayload, activePayload, savingPayload, noteActivity, sendActive, readState, ACTIVE_GAP_MS, USAGE_PATH } from '../src/usage.mjs';
import { spawn } from 'node:child_process';

const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const SECRET = 'Kundregister Nordvik, lösenord hunter2, /Users/someone/clients/nordvik';
let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.close(); });

// Every value a whole number, a ratio, null or a version, and the raw body holds none of the session's words.
function numbersOnly(u, home) {
  for (const [k, v] of Object.entries(u.body)) {
    if (k === 'event') continue;
    assert.ok(v === null || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^(\d+\.\d+\.\d+|darwin|linux|win32)$/.test(v)), `${k}: ${v}`);
  }
  for (const w of ['Nordvik', 'hunter2', 'Kundregister', '/Users/', home]) assert.ok(!u.raw.includes(w), w);
}
const waitFor = async (fn, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (fn()) return true; return fn(); };

test('setup sends one setup event, signed, with the version and the operating system only; a second sync does not repeat it', async () => {
  const t = tempHome();
  const env = { ...t.env, SAMLIFY_AUTOUPDATE: '0' };
  writeSession(env, { lines: [prompt(SECRET, Date.now() - 60_000)] });
  const before = srv.usage.length;
  assert.equal((await runBin(['setup', CODE, '--engine', srv.url, '--no-claude'], env)).status, 0);
  const sent = srv.usage.slice(before);
  const setup = sent.filter((u) => u.body.event === 'setup');
  assert.equal(setup.length, 1);
  assert.deepEqual(setup[0].body, { event: 'setup', client: VERSION, os: process.platform });
  for (const u of sent) numbersOnly(u, t.home);
  assert.equal((await runBin(['sync'], env)).status, 0);
  assert.equal(srv.usage.slice(before).filter((u) => u.body.event === 'setup').length, 1, 'once');
});

test('the saving goes from sync at most every 6 hours, the 7 days and the day so far, numbers only', async () => {
  const p = await pairedHome(srv);
  const env = { ...p.env, SAMLIFY_AUTOUPDATE: '0' };
  writeSession(env, { lines: [prompt(SECRET, Date.now() - 60_000), answer('Nordvik answer', Date.now() - 50_000, 'm1')] });
  const before = srv.usage.length;
  assert.equal((await runBin(['sync'], env)).status, 0);
  const saving = srv.usage.slice(before).filter((u) => u.body.event === 'saving');
  assert.equal(saving.length, 1);
  assert.deepEqual(Object.keys(saving[0].body).sort(), ['claude', 'client', 'day_measured', 'day_saves', 'day_used', 'day_without', 'event', 'measured', 'saves', 'times', 'used', 'without'].sort());
  assert.equal(saving[0].body.client, VERSION);
  numbersOnly(saving[0], p.home);
  // Signed like every other call: the fake server answers 401 to an unsigned or wrongly signed one and keeps nothing.
  assert.ok(srv.calls.some((c) => c.path === USAGE_PATH));
  assert.equal((await runBin(['sync', '--all'], { ...env, SAMLIFY_SYNC_GAP_MS: '0' })).status, 0);
  assert.equal(srv.usage.slice(before).filter((u) => u.body.event === 'saving').length, 1, 'not again within 6 hours');
});

test('a session start sends the active ping in the background, at most once an hour; a failed ping is counted again', async () => {
  const p = await pairedHome(srv);
  const env = { ...p.env, SAMLIFY_AUTOUPDATE: '0' };
  const before = srv.usage.length;
  const r = await runBin(['start'], env, JSON.stringify({ session_id: 'abc', source: 'resume' }));
  assert.equal(r.status, 0);
  assert.ok(await waitFor(() => srv.usage.slice(before).some((u) => u.body.event === 'active')), 'the ping arrived');
  const active = srv.usage.slice(before).filter((u) => u.body.event === 'active');
  assert.deepEqual(active[0].body, { event: 'active', client: VERSION, sessions: 1, messages: 0 });
  assert.equal((await runBin(['start'], env, JSON.stringify({ session_id: 'abd', source: 'resume' }))).status, 0);
  await new Promise((ok) => setTimeout(ok, 800));
  assert.equal(srv.usage.slice(before).filter((u) => u.body.event === 'active').length, 1, 'not again within the hour');

  // In process: counts since the last ping that went out; a failure keeps them for the next one.
  const dir = configDir(tempHome().env);
  for (const k of ['s', 's', 'm', 'm', 'm', 'x']) noteActivity(k, dir);
  const posted = [];
  const failing = { post: async () => { throw new Error('offline'); } };
  const ok = { post: async (p2, b) => { posted.push([p2, b]); return { kept: true }; } };
  const t0 = Date.now();
  await assert.rejects(sendActive({ engine: failing, client: VERSION, dir, now: t0 }));
  assert.equal(await sendActive({ engine: ok, client: VERSION, dir, now: t0 + 1000 }), false, 'the hour after a try');
  noteActivity('m', dir);
  assert.equal(await sendActive({ engine: ok, client: VERSION, dir, now: t0 + ACTIVE_GAP_MS }), true);
  assert.deepEqual(posted, [[USAGE_PATH, { event: 'active', client: VERSION, sessions: 2, messages: 4 }]]);
  assert.equal(await sendActive({ engine: ok, client: VERSION, dir, now: t0 + 2 * ACTIVE_GAP_MS }), true);
  assert.deepEqual(posted[1][1], { event: 'active', client: VERSION, sessions: 0, messages: 0 }, 'sent counts are not sent twice');
});

test('payloads: only named numbers; a number that does not read sends nothing, a ratio that does not read is null', () => {
  assert.equal(setupPayload('1.2.3', 'freebsd'), null);
  assert.equal(setupPayload('1.2.3; rm -rf', 'darwin'), null);
  assert.equal(activePayload('1.2.3', NaN, 1), null);
  assert.equal(activePayload('1.2.3', 1.5, 1), null);
  assert.equal(activePayload('1.2.3', -1, 1), null);
  const week = { saves: 2, measured: 1, used: 1000, would: 2500, times: 2.5, lines: [SECRET], text: SECRET, session: 'abc' };
  const day = { saves: 1, measured: 1, used: 400, would: 900, times: 2.25 };
  const p = savingPayload('1.2.3', '2.1.334', week, day);
  assert.deepEqual(p, { event: 'saving', client: '1.2.3', claude: '2.1.334', used: 1000, without: 2500, measured: 1, saves: 2, day_used: 400, day_without: 900, day_measured: 1, day_saves: 1, times: 2.5 });
  assert.ok(!JSON.stringify(p).includes('Nordvik'));
  assert.equal(savingPayload('1.2.3', null, { ...week, used: NaN }, day), null);
  assert.equal(savingPayload('1.2.3', null, { ...week, saves: null }, day), null, 'a save list that does not read');
  assert.equal(savingPayload('1.2.3', 'claude 2', { ...week, times: NaN }, day).times, null);
  assert.equal(savingPayload('1.2.3', 'claude 2', week, day).claude, null);
});

// The flake of 8 December 2026: a full run once saw the active ping twice within the hour. The start hook, the ping and
// the sync each read, change and write usage.json in their own process; one wrote back what it read before another's
// note, and the `active` note was lost. Here, real processes at once: no note is lost, and of several pings started
// together exactly one sends.
const USAGE = new URL('../src/usage.mjs', import.meta.url).href;
const run = (code, dir) => new Promise((ok, no) => {
  const c = spawn(process.execPath, ['--input-type=module', '-e', code, dir], { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  c.stderr.on('data', (d) => { err += d; });
  c.on('exit', (n) => (n === 0 ? ok() : no(new Error(err))));
});
test('usage.json: writers in several processes at once lose no note, and pings started together send once', async () => {
  const dir = configDir(tempHome().env);
  const writers = Array.from({ length: 6 }, (_, w) => run(`import { noteState } from ${JSON.stringify(USAGE)};
    const dir = process.argv[1];
    for (let i = 0; i < 40; i++) if (!noteState(dir, { ['w${w}_' + i]: i })) process.exit(3);`, dir));
  await Promise.all(writers);
  const st = readState(dir);
  for (let w = 0; w < 6; w++) for (let i = 0; i < 40; i++) assert.equal(st[`w${w}_${i}`], i, `w${w}_${i}`);
  assert.equal(fs.existsSync(path.join(dir, 'usage.lock')), false, 'the lock is gone');

  const dir2 = configDir(tempHome().env);
  const sent = path.join(dir2, '..', 'sent.txt');
  const now = Date.now();
  await Promise.all(Array.from({ length: 6 }, () => run(`import fs from 'node:fs';
    import { sendActive } from ${JSON.stringify(USAGE)};
    const engine = { post: async () => { fs.appendFileSync(${JSON.stringify(sent)}, 'x'); return {}; } };
    await sendActive({ engine, client: '1.2.3', dir: process.argv[1], now: ${now} });`, dir2)));
  assert.equal(fs.readFileSync(sent, 'utf8'), 'x', 'one ping');
});

test('a lock left by a writer that died is taken once it is stale; a fresh one makes the write wait, then fail, never half write', async () => {
  const { noteState } = await import('../src/usage.mjs');
  const dir = configDir(tempHome().env);
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, 'usage.lock');
  fs.writeFileSync(lock, '');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  assert.equal(noteState(dir, { a: 1 }), true, 'stale lock taken');
  fs.writeFileSync(lock, '');
  const ahead = new Date(Date.now() + 3600_000);
  fs.utimesSync(lock, ahead, ahead);
  assert.equal(noteState(dir, { a: 1 }), true, 'a lock from a clock an hour ahead is stale too');
  fs.writeFileSync(lock, '');
  const t0 = Date.now();
  assert.equal(noteState(dir, { b: 2 }), false, 'busy: nothing written');
  assert.ok(Date.now() - t0 >= 900, 'it waited first');
  assert.deepEqual(readState(dir), { a: 1 });
  fs.rmSync(lock);
});
