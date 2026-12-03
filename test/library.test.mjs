// The history library on this computer (src/library.mjs), from SYNTHETIC session files: kept in one
// file only this user can read, sealed on a Mac with a key in the login keychain (a test item of its own, deleted after),
// started again from the session files when its key is gone, left alone when the keychain does not answer, searched
// with plain word matching, kept to the newest LIB.keep parts, and deleted by forget.
// node --test --test-concurrency=1 test/library.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
