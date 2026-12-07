// Where Samlify stays out (src/off.mjs), with the real bin and the FAKE server: an excluded project's text never enters
// the library on this computer (library.bin is read back and searched for its words), is never searched, and its
// sessions get no recall and no save decision; include brings it back. A list that cannot be read fails closed. Pause
// turns Samlify off everywhere until resume. `status --json` gives states and numbers, never chat text.
// node --test --test-concurrency=1 test/off.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { startServer, pairedHome, runBin, writeSession, mcpClient, prompt, ROOT } from './helpers.mjs';
import { OFF_LINE } from '../src/tools.mjs';
import { noteSave } from '../src/pace.mjs';

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.close(); });

const ALPHA = 'The heron password rotation for alpha moves to Thursday afternoon.';
const BETA = 'Decision: the staging database for beta moves to region eu-north-1 on Friday.';
const folderOf = (p) => p.replace(/[^A-Za-z0-9]/g, '-');

// A paired home with two real project folders, alpha and beta, each with one earlier session, and the library built.
async function twoProjects() {
  const h = await pairedHome(srv);
  const mk = (name) => { const d = path.join(h.home, 'work', name); fs.mkdirSync(d, { recursive: true }); return fs.realpathSync(d); };
  const alpha = mk('alpha'), beta = mk('beta');
  const at = Date.now() - 2 * 86_400_000;
  writeSession(h.env, { project: folderOf(alpha), cwd: alpha, lines: [prompt(ALPHA, at)] });
  writeSession(h.env, { project: folderOf(beta), cwd: beta, lines: [prompt(BETA, at)] });
  assert.equal((await runBin(['sync'], h.env)).status, 0);
  return { ...h, alpha, beta };
}
// The library file read back (the tests keep it unsealed: SAMLIFY_KEYCHAIN=0).
// Its text and words only: the offsets name Claude Code's own session files, as before.
const library = (h) => { const l = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(h.env.SAMLIFY_CONNECT_HOME, 'library.bin')).subarray(5)).toString('utf8')); return JSON.stringify([l.items, l.words]); };
const hook = (h, cwd, text) => runBin(['hook'], h.env, JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'sess-off', cwd, prompt: text }));
const recalled = (r) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput?.additionalContext ?? '' : '');

test('an excluded project: its text leaves the library and never comes back in, it is not searched, and include brings it back', async () => {
  const h = await twoProjects();
  assert.match(library(h), /heron password rotation/);
  const ex = await runBin(['exclude', h.alpha], h.env);
  assert.equal(ex.status, 0, ex.stderr);
  assert.match(ex.stdout, new RegExp(`Samlify is off in ${h.alpha.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\. Its chats are out of the library`));
  const list = path.join(h.env.SAMLIFY_CONNECT_HOME, 'exclusions.json');
  assert.equal(fs.statSync(list).mode & 0o777, 0o600, 'only this user can read the list');
  assert.deepEqual(JSON.parse(fs.readFileSync(list, 'utf8')), { paths: [h.alpha] });
  assert.doesNotMatch(library(h), /heron|alpha|Thursday/);
  assert.match(library(h), /eu-north-1/);

  // New work in the excluded project, also in a folder under it: read past, never kept.
  writeSession(h.env, { project: folderOf(h.alpha), cwd: h.alpha, lines: [prompt('The kingfisher deploy key moves to the vault today.', Date.now() - 60_000)] });
  writeSession(h.env, { project: folderOf(h.alpha + '/web'), cwd: path.join(h.alpha, 'web'), lines: [prompt('The kingfisher web build runs on port 4400 now.', Date.now() - 60_000)] });
  assert.equal((await runBin(['sync'], h.env)).status, 0);
  assert.doesNotMatch(library(h), /heron|kingfisher/);

  // Its sessions: no recall, no save decision, nothing sent. Other projects: recall as before, without its text.
  const before = srv.calls.length;
  assert.equal((await hook(h, h.alpha, 'Where does the staging database go, again?')).stdout, '');
  assert.equal((await hook(h, path.join(h.alpha, 'web'), 'Where does the staging database go, again?')).stdout, '');
  assert.equal(srv.calls.length, before);
  assert.match(recalled(await hook(h, h.beta, 'Where does the staging database go, again?')), /eu-north-1/);
  assert.equal((await hook(h, h.beta, 'When does the heron password rotation move?')).stdout, '');
  const start = await runBin(['start'], h.env, JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', session_id: 's1', cwd: h.alpha }));
  assert.equal(start.stdout, '');

  // The recall tool in the excluded project says Samlify is off there.
  const m = mcpClient(h.env, h.alpha);
  assert.equal((await m.call('recall', { query: 'staging database region' })).content[0].text, OFF_LINE);
  await m.close();

  assert.equal((await runBin(['exclusions'], h.env)).stdout.trim(), h.alpha);
  const s = await runBin(['status'], h.env);
  assert.match(s.stdout, /Off in 1 project\(s\): samlify-connect exclusions/);

  const inc = await runBin(['include', h.alpha], h.env);
  assert.equal(inc.status, 0, inc.stderr);
  assert.match(library(h), /heron password rotation/);
  assert.match(library(h), /kingfisher web build/);
  assert.match((await runBin(['exclusions'], h.env)).stdout, /No project is excluded\./);
});

test('a list that cannot be read fails closed: nothing is searched or added; a library built under another list is not searched', async () => {
  const h = await twoProjects();
  const list = path.join(h.env.SAMLIFY_CONNECT_HOME, 'exclusions.json');
  fs.writeFileSync(list, 'not json', { mode: 0o600 });
  assert.equal((await hook(h, h.beta, 'Where does the staging database go, again?')).stdout, '');
  writeSession(h.env, { project: folderOf(h.beta), cwd: h.beta, lines: [prompt('The osprey cache moves to the second disk.', Date.now() - 60_000)] });
  assert.equal((await runBin(['sync'], h.env)).status, 0);
  assert.doesNotMatch(library(h), /osprey/);
  const e = await runBin(['exclusions'], h.env);
  assert.equal(e.status, 1);
  assert.match(e.stderr, /The list could not be read, so Samlify is off everywhere until it is fixed\./);
  assert.equal((await runBin(['exclude', h.alpha], h.env)).status, 1);

  // A list written behind the library's back: the old library is not searched until the next sync builds it again.
  fs.writeFileSync(list, JSON.stringify({ paths: [h.alpha] }), { mode: 0o600 });
  assert.match(library(h), /heron/);
  assert.equal((await hook(h, h.beta, 'When does the heron password rotation move?')).stdout, '');
  assert.equal((await hook(h, h.beta, 'Where does the staging database go, again?')).stdout, '');
  assert.equal((await runBin(['sync'], h.env)).status, 0);
  assert.doesNotMatch(library(h), /heron/);
  assert.match(recalled(await hook(h, h.beta, 'Where does the staging database go, again?')), /eu-north-1/);
  assert.match(library(h), /osprey/);
});

test('pause: Claude Code runs plain everywhere until resume, and status says so', async () => {
  const h = await twoProjects();
  const p = await runBin(['pause'], h.env);
  assert.equal(p.status, 0);
  assert.match(p.stdout, /Paused: Claude Code runs without Samlify\. On again: samlify-connect resume/);
  const before = srv.calls.length;
  assert.equal((await hook(h, h.beta, 'Where does the staging database go, again?')).stdout, '');
  assert.equal(srv.calls.length, before);
  assert.match((await runBin(['status'], h.env)).stdout, /Paused: Claude Code runs without Samlify until samlify-connect resume\./);
  const m = mcpClient(h.env, h.beta);
  assert.equal((await m.call('recall', { query: 'staging database region' })).content[0].text, OFF_LINE);
  await m.close();
  assert.equal(JSON.parse((await runBin(['status', '--json'], h.env)).stdout).paused, true);
  assert.equal((await runBin(['resume'], h.env)).status, 0);
  assert.match(recalled(await hook(h, h.beta, 'Where does the staging database go, again?')), /eu-north-1/);
  assert.doesNotMatch((await runBin(['status'], h.env)).stdout, /Paused/);
});

test('status --json: one object of states and numbers, the last save time, and no text of any chat', async () => {
  const h = await twoProjects();
  const dir = h.env.SAMLIFY_CONNECT_HOME;
  const empty = JSON.parse((await runBin(['status', '--json'], { ...h.env, SAMLIFY_CLAUDE_BIN: '/nonexistent' })).stdout);
  assert.deepEqual(empty, { version: JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, connected: true, paused: false, claude: { version: null, check: null }, exclusions: 0, saving: null, lastSave: null, reader: null });
  fs.writeFileSync(path.join(dir, 'meter.json'), JSON.stringify({ times: 1.8, measured: 3, used: 610000, without: 1100000, at: 1796000000000 }));
  noteSave({ kind: 'save', id: 'r1', from: 'a' }, dir);
  await runBin(['exclude', h.alpha], h.env);
  const r = await runBin(['status', '--json'], { ...h.env, SAMLIFY_CLAUDE_BIN: path.join(ROOT, 'test', 'stub-claude.mjs') });
  const j = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(j), ['version', 'connected', 'paused', 'claude', 'exclusions', 'saving', 'lastSave', 'reader']);
  assert.deepEqual(j.claude, { version: '2.1.334', check: 'good' });
  assert.equal(j.exclusions, 1);
  assert.deepEqual(j.saving, { used: 610000, without: 1100000, times: 1.8, measured: 3, at: 1796000000000 });
  assert.ok(Date.now() - Date.parse(j.lastSave) < 60_000);
  assert.doesNotMatch(r.stdout, /heron|staging|alpha|beta|work/);
  assert.equal(r.stdout.trim().split('\n').length, 1);
});
