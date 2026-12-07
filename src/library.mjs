/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The person's history library, on this computer only (William, 3 December 2026, after a pilot company asked whether chats can
// leak): built from Claude Code's own session files (history.mjs turnsSince: typed messages and Claude's text answers,
// secrets removed), kept in Samlify's folder as one file only this user can read, sealed on a Mac with a key in the
// login keychain (keyOf below), and searched here by the recall hook and the recall tool. No text of it, no question
// and no file or folder name is sent anywhere.
//
// The search is plain word matching: the question's words, a rare word counting more than a common one, at least two
// of them in a passage (one for a one word question) holding a share of the weight of the question's words the library
// knows, and the slice of the passage around them. Nothing in it is
// particular to Samlify.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { configDir } from './device.mjs';
import { turnsSince, localDay } from './history.mjs';
import { exclusions, exKey } from './off.mjs';

// keep: the newest passages kept; rounds x perRound: the most one update reads; answers: passages a question gets.
// Before each prompt (findIn with `prompt`), measured on the 40-turn benchmark of 4 Dec 2026 (33 recalls, 52.3 KB, 13
// of them the prompt itself): a passage must score `clear` (`clearElsewhere` from another folder, where every hit under
// it was unrelated), one that repeats the prompt or an earlier passage (`same`, share of words) is left out, and all of
// them together hold at most `budget` characters: one full window (in that run the first passage averaged 446
// characters, and in 17 of 33 the second was the first again) and room for a short second, never a stub under `least`.
export const LIB = Object.freeze({ keep: 20000, rounds: 200, perRound: 2000, answers: 3, words: 12, window: 700, floor: 0.34, clear: 0.5, clearElsewhere: 0.75, same: 0.6, budget: 900, least: 250 });
// The library's own format: 2 since each item names its session (0.5.3); an older file is built again once.
const FORMAT = 2;
const MAGIC = Buffer.from('SLB1');
const PLAIN = 0, SEALED = 1;
export const libraryFile = (dir = configDir()) => path.join(dir, 'library.bin');

// ---------- the key ----------

// On a Mac the key lives in the person's login keychain (the `security` tool, a generic password); everywhere else there
// is no keychain we can count on, and the library is kept as a file only this user can read. The key never leaves the
// computer and is never written to a file. keyOf() answers one of four things:
//   { key }           the 32 byte key
//   { none: true }    no keychain on this computer (or SAMLIFY_KEYCHAIN=0): the library is kept unsealed
//   { missing: true } a keychain, but no key in it yet (create: true makes one)
//   { error: true }   the keychain did not answer (locked, slow, refused): nothing is read or written this time

const SERVICE = 'Samlify Connect library';
const NOT_FOUND = 44; // security(1): the item could not be found
const WAIT_MS = 3000;

// SAMLIFY_KEYCHAIN_SERVICE names another item (the tests' own), letters, digits, spaces, dots and dashes only.
const serviceOf = (env) => (/^[A-Za-z0-9 ._-]{1,80}$/.test(String(env.SAMLIFY_KEYCHAIN_SERVICE ?? '')) ? env.SAMLIFY_KEYCHAIN_SERVICE : SERVICE);
const accountOf = () => { try { const u = os.userInfo().username; return /^[A-Za-z0-9._-]{1,64}$/.test(u) ? u : 'samlify'; } catch { return 'samlify'; } };
export const keychainOn = (env = process.env) => process.platform === 'darwin' && env.SAMLIFY_KEYCHAIN !== '0';

function read(env) {
  const r = spawnSync('/usr/bin/security', ['find-generic-password', '-s', serviceOf(env), '-a', accountOf(), '-w'], { encoding: 'utf8', timeout: WAIT_MS, stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.status === NOT_FOUND) return { missing: true };
  const hex = String(r.stdout ?? '').trim();
  if (r.status !== 0 || !/^[0-9a-f]{64}$/.test(hex)) return { error: true };
  return { key: Buffer.from(hex, 'hex') };
}

export function keyOf({ env = process.env, create = false } = {}) {
  if (!keychainOn(env)) return { none: true };
  const got = read(env);
  if (!got.missing || !create) return got;
  // Written through security's own prompt on stdin, so the key is never on a command line another process can list.
  const hex = crypto.randomBytes(32).toString('hex');
  const w = spawnSync('/usr/bin/security', ['-i'], { input: `add-generic-password -s "${serviceOf(env)}" -a "${accountOf()}" -w ${hex}\n`, encoding: 'utf8', timeout: WAIT_MS, stdio: ['pipe', 'ignore', 'ignore'] });
  if (w.status !== 0) return { error: true };
  // Read back: only a key the keychain really holds may seal anything, or the library could not be opened again.
  const back = read(env);
  return back.key && back.key.toString('hex') === hex ? back : { error: true };
}

// Deletes the key. true when it is gone (or there never was a keychain).
export function dropKey(env = process.env) {
  if (!keychainOn(env)) return true;
  const r = spawnSync('/usr/bin/security', ['delete-generic-password', '-s', serviceOf(env), '-a', accountOf()], { timeout: WAIT_MS, stdio: 'ignore' });
  return r.status === 0 || r.status === NOT_FOUND;
}

// ---------- words ----------

const COMMON = new Set(('the and for you your are was were with that this have has had not but can could would should will what when where which who how why from into about '
  + 'also just then than them they their there here been being some any all one two its our out use used using please make let get got did does done '
  + 'och att det som en ett är var har hade inte men kan kunde ska skulle vill vad när där vilken vem hur varför från till om också bara sedan än dem de deras här varit några alla '
  + 'vi oss din ditt dina min mitt mina jag du han hon den detta dessa för med på av ut upp gör göra gjorde fick få').split(' '));
export const wordsOf = (text) => (typeof text === 'string' ? (text.toLowerCase().match(/[\p{L}\p{N}_.-]*[\p{L}\p{N}][\p{L}\p{N}_.-]*/gu) ?? []) : [])
  .map((w) => w.replace(/^[._-]+|[._-]+$/g, '')).filter((w) => w.length >= 3 && !COMMON.has(w));

// ---------- the file ----------

const empty = () => ({ v: 1, f: FORMAT, offsets: {}, items: [], words: {} });

// Every word of every passage, to the passages it is in. Built again whole at each update, never patched.
function postings(items) {
  const words = Object.create(null);
  items.forEach((it, i) => { for (const w of new Set(wordsOf(it[2]))) (words[w] ??= []).push(i); });
  return words;
}

// { lib } when the file opened, { lib: empty } when there is none, null when it is there but cannot be opened with
// this key (or with no key): the reader then finds nothing, and the writer starts again from the session files.
function open(file, key) {
  let buf;
  try { buf = fs.readFileSync(file); } catch (err) { return err?.code === 'ENOENT' ? { lib: empty(), fresh: true } : null; }
  if (buf.length < 5 || !buf.subarray(0, 4).equals(MAGIC)) return null;
  try {
    let gz;
    if (buf[4] === PLAIN) gz = buf.subarray(5);
    else if (buf[4] === SEALED && key && buf.length > 33) {
      const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(5, 17));
      d.setAAD(buf.subarray(0, 5));
      d.setAuthTag(buf.subarray(17, 33));
      gz = Buffer.concat([d.update(buf.subarray(33)), d.final()]);
    } else return null;
    const lib = JSON.parse(zlib.gunzipSync(gz).toString('utf8'));
    if (!lib || lib.v !== 1 || !Array.isArray(lib.items) || !lib.offsets || typeof lib.offsets !== 'object' || !lib.words || typeof lib.words !== 'object') return null;
    return { lib, sealed: buf[4] === SEALED };
  } catch { return null; }
}

function save(file, lib, key) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(lib), 'utf8'));
  let out;
  if (key) {
    const head = Buffer.concat([MAGIC, Buffer.from([SEALED])]);
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(head);
    const body = Buffer.concat([c.update(gz), c.final()]);
    out = Buffer.concat([head, iv, c.getAuthTag(), body]);
  } else out = Buffer.concat([MAGIC, Buffer.from([PLAIN]), gz]);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, out, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const sigOf = (at, source, text) => crypto.createHash('sha256').update(`${source}|${at}|${text}`).digest('base64url').slice(0, 16);

// ---------- update: what is new in Claude Code's session files goes into the library ----------

// { added, total, sealed } | { skipped }. Run by the history sync (SessionEnd, setup, a session start that finds work
// left). A keychain that does not answer skips this run and changes nothing.
export function updateLibrary({ env = process.env, dir = configDir(env), now = Date.now() } = {}) {
  try { os.setPriority(19); } catch { /* not allowed here: it runs at the normal priority */ }
  const k = keyOf({ env, create: true });
  if (k.error || k.missing) return { skipped: 'keychain' };
  const key = k.key ?? null;
  const file = libraryFile(dir);
  const ex = exclusions(env);
  if (ex.broken) return { skipped: 'exclusions' };
  let got = open(file, key);
  // Built under another list of excluded projects (off.mjs): started again, so nothing of one now out stays in.
  if (got && ((got.lib.ex ?? '') !== exKey(ex) || got.lib.f !== FORMAT)) got = { lib: empty(), fresh: true };
  // A library that cannot be opened (its key is gone, or the file is damaged) is started again from the session files.
  const lib = got?.lib ?? empty();
  lib.ex = exKey(ex);
  const seen = new Set(lib.items.map((it) => it[3]));
  const had = lib.items.length;
  let added = 0;
  for (let round = 0; round < LIB.rounds; round++) {
    const before = JSON.stringify(lib.offsets);
    const { items, offsets } = turnsSince(lib.offsets, { env, now, limit: LIB.perRound, ex });
    for (const it of items) {
      const sig = sigOf(it.at, it.source, it.text);
      if (seen.has(sig)) continue;
      seen.add(sig);
      lib.items.push([it.at, it.source, it.text, sig, it.session ?? '']);
      added++;
    }
    lib.offsets = offsets;
    if (!items.length && JSON.stringify(offsets) === before) break;
  }
  if (added || !got || got.fresh || (key && !got.sealed)) {
    // Kept to the newest LIB.keep: then every word is listed again. Else only the new parts' words are added.
    if (lib.items.length > LIB.keep) {
      lib.items = lib.items.sort((a, b) => a[0] - b[0]).slice(-LIB.keep);
      lib.words = postings(lib.items);
    } else if (!got || got.fresh) lib.words = postings(lib.items);
    else {
      for (let i = had; i < lib.items.length; i++) {
        for (const w of new Set(wordsOf(lib.items[i][2]))) (Object.hasOwn(lib.words, w) ? lib.words[w] : (lib.words[w] = [])).push(i);
      }
    }
    // The list changed while this ran: nothing is written, and the next run starts again under the new list.
    if (exKey(exclusions(env)) !== lib.ex) return { skipped: 'exclusions' };
    save(file, lib, key);
  }
  return { added, total: lib.items.length, sealed: !!key };
}

// ---------- search ----------

// The slice of `text` that holds the first of the words found, at most `window` characters, cut at a line end where it can.
function sliceAround(text, found, window) {
  if (text.length <= window) return text.trim();
  const low = text.toLowerCase();
  const at = found.map((w) => low.indexOf(w)).filter((i) => i >= 0);
  let start = Math.max(0, (at.length ? Math.min(...at) : 0) - Math.floor(window / 4));
  const nl = text.lastIndexOf('\n', start);
  if (nl >= 0 && start - nl < 120) start = nl + 1;
  return text.slice(start, start + window).trim();
}

// Word sets that share at least `LIB.same` of their words (of the two together): the same text, near enough.
const setOf = (text) => new Set(wordsOf(text));
function alike(a, b) {
  if (!a.size || !b.size) return false;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both) >= LIB.same;
}

// [{ date, source, text }], best first, at most `max`. Pure: the library as read.
// `prompt` (the recall before a prompt): { session, folder }. Then nothing comes from that session, nothing that repeats
// the prompt or a passage already taken, each passage must score clearly (LIB.clear, LIB.clearElsewhere when it is from
// another folder than `folder`), and the passages together stay within LIB.budget characters. No clear hit: none.
export function findIn(lib, query, { max = LIB.answers, prompt = null } = {}) {
  if (!lib || !Array.isArray(lib.items) || !lib.items.length || typeof query !== 'string') return [];
  const q = [...new Set(wordsOf(query))].slice(0, LIB.words);
  if (!q.length) return [];
  const list = (w) => (Object.hasOwn(lib.words, w) && Array.isArray(lib.words[w]) ? lib.words[w] : []);
  const n = lib.items.length;
  const weight = new Map(q.map((w) => [w, Math.log(1 + (n + 1) / (1 + list(w).length))]));
  // The share is of what the library can answer at all: a word in no passage (a new name, a typo, a key) never matches,
  // and counting it would only push every passage under the floor.
  const total = q.reduce((s, w) => s + (list(w).length ? weight.get(w) : 0), 0);
  if (!(total > 0)) return [];
  const need = q.length === 1 ? 1 : 2;
  const found = new Map();
  for (const w of q) for (const i of list(w)) if (Number.isSafeInteger(i) && i >= 0 && i < n) (found.get(i) ?? found.set(i, []).get(i)).push(w);
  const hits = [];
  for (const [i, ws] of found) {
    if (ws.length < need) continue;
    const score = ws.reduce((s, w) => s + weight.get(w), 0) / total;
    // A score that does not read is no hit.
    if (Number.isFinite(score) && score >= LIB.floor) hits.push({ i, ws, score });
  }
  hits.sort((a, b) => b.score - a.score || lib.items[b.i][0] - lib.items[a.i][0]);
  const out = [];
  const taken = prompt ? [setOf(query)] : [];
  const session = prompt && typeof prompt.session === 'string' ? prompt.session : '';
  const folder = prompt && typeof prompt.folder === 'string' ? prompt.folder.slice(0, 50) : '';
  let room = LIB.budget;
  for (const h of hits) {
    if (out.length >= max) break;
    const [at, source, text, , from] = lib.items[h.i];
    if (!Number.isSafeInteger(at) || typeof source !== 'string' || typeof text !== 'string') continue;
    let slice = sliceAround(text, h.ws, LIB.window);
    if (prompt) {
      if (session && from === session) continue;
      if (h.score < (folder && source.startsWith(`${folder} · `) ? LIB.clear : LIB.clearElsewhere)) continue;
      const set = setOf(slice);
      if (taken.some((t) => alike(t, set))) continue;
      if (room < LIB.least) break;
      if (slice.length > room) slice = slice.slice(0, room - 1).trimEnd() + '…';
      room -= slice.length;
      taken.push(set);
    }
    out.push({ date: localDay(at), source, text: slice });
  }
  return out;
}

// The passages for `query` from this computer's library: [] when there is none, it is locked, or nothing answers.
// `prompt`: as findIn, for the recall before a prompt.
export function searchLibrary(query, { env = process.env, dir = configDir(env), prompt = null } = {}) {
  const k = keyOf({ env, create: false });
  if (k.error) return [];
  const got = open(libraryFile(dir), k.key ?? null);
  // A library built under another list of excluded projects is not searched until it is built again.
  return got && (got.lib.ex ?? '') === exKey(exclusions(env)) ? findIn(got.lib, query, { prompt }) : [];
}

// Deletes the library on this computer (and a copy a stopped update left) and its key. true when both are gone.
export function forgetLibrary({ env = process.env, dir = configDir(env) } = {}) {
  try {
    for (const f of fs.readdirSync(dir)) if (f.startsWith('library.bin')) fs.rmSync(path.join(dir, f), { force: true });
  } catch (err) { if (err?.code !== 'ENOENT') return false; }
  return dropKey(env);
}
