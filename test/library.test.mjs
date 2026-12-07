// The history library on this computer (src/library.mjs), from SYNTHETIC session files: kept in one
// file only this user can read, sealed on a Mac with a key in the login keychain (a test item of its own, deleted after),
// started again from the session files when its key is gone, left alone when the keychain does not answer, searched
// with plain word matching, kept to the newest LIB.keep parts, and deleted by forget.
// node --test --test-concurrency=1 test/library.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { tempHome, writeSession, prompt, answer } from './helpers.mjs';
import { updateLibrary, searchLibrary, findIn, libraryFile, forgetLibrary, wordsOf, keyOf, LIB } from '../src/library.mjs';

const NOW = Date.now();
const H = 3600_000;
const MAC = process.platform === 'darwin';
const SERVICE = `Samlify Connect test ${process.pid}`;
after(() => { if (MAC) spawnSync('/usr/bin/security', ['delete-generic-password', '-s', SERVICE], { stdio: 'ignore' }); });

const home = (extra = {}) => { const t = tempHome(); return { ...t, opts: { env: { ...t.env, ...extra }, dir: t.env.SAMLIFY_CONNECT_HOME, now: NOW } }; };
const seed = (env, text = 'Decision: the staging database for Nordvik Bygg moves to region eu-north-1 on Friday.') =>
  writeSession(env, { lines: [prompt(text, NOW - 5 * H), answer('Noted. The invoices go out on the 25th with 25 percent VAT.', NOW - 5 * H + 1000, 'msg_1')] });

test('unsealed where there is no keychain: one file only this user can read, in a folder only this user can open', () => {
  const t = home();
  seed(t.opts.env);
  assert.deepEqual(updateLibrary(t.opts), { added: 2, total: 2, sealed: false });
  const file = libraryFile(t.opts.dir);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o077, 0, 'no one else may list the folder');
  assert.equal(fs.readFileSync(file).subarray(0, 5).toString('latin1'), 'SLB1\u0000');
  assert.equal(searchLibrary('which region does the staging database move to?', t.opts)[0].source, 'nordvik-api · Claude Code · you');
  // A later update adds only the new part's words to the list, also a word that is a plain object's own field name.
  writeSession(t.opts.env, { lines: [prompt('The constructor of quasarbeam lives in hasOwnProperty land.', NOW - H)] });
  assert.deepEqual(updateLibrary(t.opts), { added: 1, total: 3, sealed: false });
  assert.deepEqual(searchLibrary('constructor quasarbeam', t.opts).map((p) => p.text), ['The constructor of quasarbeam lives in hasOwnProperty land.']);
  assert.equal(searchLibrary('which region does the staging database move to?', t.opts).length, 1, 'the earlier parts are still found');
  // A copy a stopped update left behind goes with forget.
  fs.writeFileSync(file + '.4242.tmp', 'left over');
  assert.equal(forgetLibrary(t.opts), true);
  assert.deepEqual(fs.readdirSync(t.opts.dir).filter((f) => f.startsWith('library')), []);
});

test('sealed on a Mac: the key is in the keychain, the file holds no word of the text, and it opens only with that key', { skip: !MAC && 'no keychain here' }, () => {
  const t = home({ SAMLIFY_KEYCHAIN: '1', SAMLIFY_KEYCHAIN_SERVICE: SERVICE });
  seed(t.opts.env);
  assert.deepEqual(updateLibrary(t.opts), { added: 2, total: 2, sealed: true });
  const raw = fs.readFileSync(libraryFile(t.opts.dir));
  assert.equal(raw.subarray(0, 5).toString('latin1'), 'SLB1\u0001');
  assert.ok(keyOf({ env: t.opts.env }).key, 'the key is in the keychain');
  assert.equal(searchLibrary('staging database region', t.opts).length, 1);
  // Read without the keychain: it does not open, so nothing is found and nothing is shown.
  assert.deepEqual(searchLibrary('staging database region', { ...t.opts, env: { ...t.opts.env, SAMLIFY_KEYCHAIN: '0' } }), []);
  // The key gone (a new Mac, a reset keychain): the next update starts again from the session files under a new key.
  assert.equal(spawnSync('/usr/bin/security', ['delete-generic-password', '-s', SERVICE], { stdio: 'ignore' }).status, 0);
  assert.deepEqual(searchLibrary('staging database region', t.opts), [], 'no key, no answer');
  assert.deepEqual(updateLibrary(t.opts), { added: 2, total: 2, sealed: true });
  assert.equal(searchLibrary('staging database region', t.opts).length, 1);
  // forget deletes the file and the key.
  assert.equal(forgetLibrary(t.opts), true);
  assert.ok(!fs.existsSync(libraryFile(t.opts.dir)));
  assert.ok(keyOf({ env: t.opts.env }).missing, 'the key is deleted too');
});

test('a damaged file is no answer, and the next update starts it again from the session files', () => {
  const t = home();
  seed(t.opts.env);
  updateLibrary(t.opts);
  fs.writeFileSync(libraryFile(t.opts.dir), 'SLB1\u0000not gzip at all');
  assert.deepEqual(searchLibrary('staging database region', t.opts), []);
  assert.deepEqual(updateLibrary(t.opts), { added: 2, total: 2, sealed: false });
  assert.equal(searchLibrary('staging database region', t.opts).length, 1);
});

const lib = (texts, at0 = NOW - 10 * H) => {
  const items = texts.map((t, i) => [at0 + i * 1000, `p${i} · Claude Code · you`, t, `s${i}`]);
  const words = Object.create(null);
  items.forEach((it, i) => { for (const w of new Set(wordsOf(it[2]))) (words[w] ??= []).push(i); });
  // As read back from the file: a plain object again.
  return JSON.parse(JSON.stringify({ v: 1, offsets: {}, items, words }));
};

test('the search: two of the question\'s words in a passage, a rare word counts more, newer first on a tie, at most three', () => {
  const l = lib([
    'The staging database moves to eu-north-1 on Friday.',
    'The database backup runs nightly.',
    'Staging is green again.',
    'The logo is orange.',
    'staging database again, the newest note',
  ]);
  const got = findIn(l, 'where does the staging database move?');
  assert.deepEqual(got.map((p) => p.source), ['p4 · Claude Code · you', 'p0 · Claude Code · you'], 'both words: newest first on a tie; one word alone is no hit');
  const logo = findIn(l, 'logo');
  assert.deepEqual(logo.map((p) => [p.source, p.text]), [['p3 · Claude Code · you', 'The logo is orange.']], 'a one word question needs that word');
  assert.match(logo[0].date, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(findIn(l, 'the and for'), [], 'only common words: nothing to search for');
  assert.equal(findIn(l, 'staging database refuse sk-ant-api03-SYNTHETICA1b2C3d4 zorblax now').length, 2, 'words the library has never seen do not push a passage out');
  assert.deepEqual(findIn(l, 'zorblax quintel'), [], 'nothing the library knows');
  assert.equal(findIn(lib(Array.from({ length: 9 }, (_, i) => `staging database note ${i}`)), 'staging database').length, LIB.answers);
});

test('words that are names of a plain object\'s own fields find nothing they should not', () => {
  const l = lib(['the constructor of the toString helper is in hasOwnProperty land']);
  assert.equal(findIn(l, 'constructor toString').length, 1);
  assert.deepEqual(findIn(l, 'valueOf __proto__ isPrototypeOf'), []);
  assert.deepEqual(findIn({ ...l, words: JSON.parse('{"__proto__":[0]}') }, '__proto__ constructor'), []);
});

test('a long passage is cut around the words found, at most LIB.window characters', () => {
  const long = 'filler line\n'.repeat(200) + 'the staging database moves to eu-north-1\n' + 'more filler\n'.repeat(200);
  const [p] = findIn(lib([long]), 'staging database');
  assert.ok(p.text.length <= LIB.window);
  assert.match(p.text, /staging database moves to eu-north-1/);
});

test('the library keeps the newest LIB.keep parts', () => {
  const t = home();
  const lines = [];
  for (let i = 0; i < LIB.keep + 5; i++) lines.push(prompt(`Note kx${i}q about the staging database move.`, NOW - 20 * H + i));
  writeSession(t.opts.env, { lines });
  const r = updateLibrary(t.opts);
  assert.deepEqual(r, { added: LIB.keep + 5, total: LIB.keep, sealed: false });
  // The oldest five are gone, the newest is there.
  assert.deepEqual(searchLibrary('kx4q staging', t.opts), []);
  assert.deepEqual(searchLibrary(`kx${LIB.keep + 4}q staging`, t.opts).map((p) => p.text), [`Note kx${LIB.keep + 4}q about the staging database move.`]);
});

// 4 Dec 2026 benchmark: 33 recalls, 52.3 KB in all; 13 quoted the prompt just typed and in 17 the second passage was
// the first again. Before a prompt (findIn with `prompt`) recall now leaves those out and stays small.
const libS = (rows) => {
  const items = rows.map(([text, session = '', folder = 'shop'], i) => [Date.now() - (rows.length - i) * 1000, `${folder} · Claude Code · you`, text, `s${i}`, session]);
  const words = {};
  items.forEach((it, i) => { for (const w of new Set(wordsOf(it[2]))) (words[w] ??= []).push(i); });
  return JSON.parse(JSON.stringify({ v: 1, offsets: {}, items, words }));
};
const HERE = { session: 'live-1', folder: 'shop' };

test('recall before a prompt: never from the session itself', () => {
  const l = libS([['refund total may never exceed the order total, in integer cents', 'live-1'], ['refund total is capped by the order total in integer cents', 'old-2']]);
  const q = 'how do refunds work with the order total cap?';
  assert.equal(findIn(l, q).length, 2, 'the plain search (the recall tool) still finds both');
  assert.deepEqual(findIn(l, q, { prompt: HERE }).map((p) => p.text), ['refund total is capped by the order total in integer cents']);
});

test('recall before a prompt: not the prompt again, and no passage twice or nearly twice', () => {
  const prompt = 'Add refunds: refund(store, order_id, amount) appends to a refunds list; the total refunded may never exceed the order total.';
  const l = libS([
    [prompt, 'other-run'],
    ['Add refunds: refund(store, order_id, amount) appends to a refunds list; the total refunded may never exceed the total.', 'other-run-2'],
    ['Refunds are in: refund(store, order_id, amount) checks the total refunded against the order total and stores cents.', 'a'],
    ['Refunds are in: refund(store, order_id, amount) checks the total refunded against the order total and stores cents!', 'b'],
    // Unrelated history, so the words of the question weigh as in a real library.
    ...['the logo stays orange', 'deploy on friday', 'add a list of appends to the log', 'never exceed the rate limit', 'the meeting may move'].map((t) => [t, 'z']),
  ]);
  const got = findIn(l, prompt, { prompt: HERE });
  assert.equal(got.length, 1, JSON.stringify(got));
  assert.match(got[0].text, /^Refunds are in/);
});

test('recall before a prompt: nothing when nothing answers clearly, and a stricter bar for other folders', () => {
  const l = libS([
    ['the staging database moves to eu-north-1 on friday', 's1', 'infra'],
    ['the logo stays orange', 's2', 'shop'],
  ]);
  const q = 'when does the staging database move, and what about the backups, the invoices and the logo?';
  assert.ok(findIn(l, q).length >= 1, 'the plain search finds the weak hits');
  assert.deepEqual(findIn(l, q, { prompt: HERE }), [], 'weak hits are not added to a prompt');
  const strong = 'when does the staging database move to eu-north-1?';
  assert.equal(findIn(l, strong, { prompt: HERE }).length, 1, 'a clear hit from another folder still comes');
});

test('recall before a prompt: all passages together stay within LIB.budget characters, no stub under LIB.least', () => {
  const long = (k) => `staging database note ${k} ` + 'with more words about the staging database move '.repeat(30);
  const l = libS([[long('alpha'), 'a'], [long('beta zulu'), 'b'], [long('gamma yankee'), 'c']]);
  const got = findIn(l, 'staging database move', { prompt: HERE });
  const total = got.reduce((s, p) => s + p.text.length, 0);
  assert.ok(got.length >= 1 && total <= LIB.budget, `${got.length} passages, ${total} characters`);
  for (const p of got) assert.ok(p.text.length >= LIB.least || got.length === 1);
});

test('the library records each passage\'s session, and a library of the older format is built again once', () => {
  const t = home();
  const { session } = seed(t.opts.env);
  updateLibrary(t.opts);
  const file = libraryFile(t.opts.dir);
  const read = () => JSON.parse(zlib.gunzipSync(fs.readFileSync(file).subarray(5)).toString('utf8'));
  const lib = read();
  assert.ok(lib.items.every((it) => it[4] === session));
  // An older library: no format mark, items without a session. The next update builds it again from the session files.
  const old = { ...lib, f: undefined, items: lib.items.map((it) => it.slice(0, 4)) };
  fs.writeFileSync(file, Buffer.concat([Buffer.from('SLB1'), Buffer.from([0]), zlib.gzipSync(Buffer.from(JSON.stringify(old)))]));
  updateLibrary(t.opts);
  assert.ok(read().items.every((it) => it[4] === session), 'built again with sessions');
});
