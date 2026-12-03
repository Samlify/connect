/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// How the `samlify` command (wrap.mjs) and Claude Code's hooks (hook.mjs) talk when Samlify saves: small files in a
// folder of this run that only this user can read. The command owns run.json and the note files; a hook only writes a
// request and reads a verdict. One request at a time (an existing request.json refuses a second), and a request is
// taken by renaming it, so the command and a hook that gives up can never both act on it.
//
//   run.json             { wrapper, child, passed: [hash of each message passed on] }      (the command)
//   request.json         { id, at, started, pid, prompt, note, from, turns, wasPassed }   (a hook asks)
//   verdict-<id>.json    { saved }                                                         (the command answers)
//   stopped              no more requests for this run (either side)
//   note-<n>.json        { id, prompt, note, from }: what the next session starts with

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { configDir } from './device.mjs';

export const RUN_ENV = 'SAMLIFY_RUN';
export const NOTE_ENV = 'SAMLIFY_NOTE';
// Set on every claude the `samlify` command starts, so the SessionStart hook notes the session for the meter (saving.mjs).
export const WRAP_ENV = 'SAMLIFY_WRAPPED';
// verdict: how long a hook waits for the command (it must have ended Claude Code by then); exit: how long the command
// waits for Claude Code to end after it is asked to.
export const WAIT = Object.freeze({ poll: 50, exit: 3000, verdict: 4500 });
// Whether the command may still end claude for request `req`: the hook waits WAIT.verdict, then WAIT.exit + 1000
// more, so claude must be told to end within WAIT.verdict of the request for the verdict (at most WAIT.exit later) to
// reach the hook. Later, and the hook may have given up and let claude send the message itself: then no, or the
// message would go to two sessions. A request without a time cannot be timed: no.
export const inTime = (req, now = Date.now()) => Number.isSafeInteger(req?.at) && now >= req.at && now - req.at <= WAIT.verdict;

export const hashOf = (prompt) => crypto.createHash('sha256').update(String(prompt).trim()).digest('hex');
const writeJson = (file, data) => { fs.writeFileSync(file + '.tmp', JSON.stringify(data), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); };
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function newRun(root = path.join(configDir(), 'runs')) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  // A run left behind by a crash is cleared after a day.
  for (const d of fs.readdirSync(root)) {
    const p = path.join(root, d);
    try { if (Date.now() - fs.statSync(p).mtimeMs > 86_400_000) fs.rmSync(p, { recursive: true, force: true }); } catch { /* gone */ }
  }
  return fs.mkdtempSync(path.join(root, 'run-'));
}
export const readRun = (dir) => readJson(path.join(dir, 'run.json'));
export const writeRun = (dir, state) => writeJson(path.join(dir, 'run.json'), state);
export const isStopped = (dir) => fs.existsSync(path.join(dir, 'stopped'));
export function stopSaving(dir) { try { fs.writeFileSync(path.join(dir, 'stopped'), ''); } catch { /* the run is gone */ } }

// The hook's side. Returns the request id, or null when another request waits or the folder cannot be written.
export function requestSave(dir, req) {
  const id = crypto.randomBytes(8).toString('hex');
  const tmp = path.join(dir, `request-${id}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify({ ...req, id }), { mode: 0o600 });
    fs.linkSync(tmp, path.join(dir, 'request.json')); // fails when one is there already
    return id;
  } catch { return null; } finally { try { fs.rmSync(tmp, { force: true }); } catch { /* fine */ } }
}
// true when the request was still waiting and is now withdrawn; false when the command took it first.
export function withdraw(dir, id) {
  const r = readJson(path.join(dir, 'request.json'));
  if (!r || r.id !== id) return false;
  try { fs.renameSync(path.join(dir, 'request.json'), path.join(dir, `withdrawn-${id}.json`)); return true; } catch { return false; }
}
export async function verdictOf(dir, id, ms = WAIT.verdict) {
  const file = path.join(dir, `verdict-${id}.json`);
  for (const end = Date.now() + ms; Date.now() < end; await sleep(WAIT.poll)) {
    const v = readJson(file);
    if (v) return v;
  }
  return null;
}

// The command's side.
export function takeRequest(dir) {
  const taken = path.join(dir, `taken-${crypto.randomBytes(6).toString('hex')}.json`);
  try { fs.renameSync(path.join(dir, 'request.json'), taken); } catch { return null; }
  return readJson(taken) ?? { id: null };
}
export const answer = (dir, id, saved) => { if (typeof id === 'string' && /^[0-9a-f]{16}$/.test(id)) writeJson(path.join(dir, `verdict-${id}.json`), { saved }); };
export function writeNote(dir, n, data) { const f = path.join(dir, `note-${n}.json`); writeJson(f, data); return f; }

// The next session's start hook takes the note once: the file is renamed before it is read.
export function takeNote(file) {
  if (typeof file !== 'string' || !file.endsWith('.json')) return null;
  const used = file.replace(/\.json$/, '.used');
  try { fs.renameSync(file, used); } catch { return null; }
  return readJson(used);
}

// The ledger of saves for the saving line: ids and session ids only, never a prompt or a note. A save's line is the
// one with `from` (the session it went on from); `start` names the session it went on in; `session` notes a session
// that ran through `samlify`.
const LEDGER = 'save-ledger.jsonl';
// Before 0.5.2 this ledger had another name. Any ledger file here other than this one and the recall ledger
// (saving.mjs) is that file: its lines are added to this one, once, and it is removed. A line read twice counts once.
function ledgerOf(dir) {
  try {
    for (const name of fs.readdirSync(dir)) {
      if (name === LEDGER || name === 'recall-ledger.jsonl' || !/^[a-z]+-ledger\.jsonl$/.test(name)) continue;
      const old = path.join(dir, name);
      fs.appendFileSync(path.join(dir, LEDGER), fs.readFileSync(old), { mode: 0o600 });
      fs.rmSync(old, { force: true });
    }
  } catch { /* read where it is next time */ }
  return path.join(dir, LEDGER);
}
export function noteSave(entry, dir = configDir()) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(ledgerOf(dir), JSON.stringify({ at: Date.now(), ...entry }) + '\n', { mode: 0o600 });
  } catch { /* the saving line then counts one save less */ }
}
// The saves since `sinceMs`, [] when none was ever noted, null when the ledger is there but cannot be read.
export function readSaves(dir, sinceMs) {
  let text = '';
  try { text = fs.readFileSync(ledgerOf(dir), 'utf8'); } catch (err) { return err?.code === 'ENOENT' ? [] : null; } // null: it cannot count
  const byId = new Map();
  for (const line of text.split('\n')) {
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if (!r || typeof r.id !== 'string' || !(r.at >= sinceMs)) continue;
    const e = byId.get(r.id) ?? {};
    if (r.kind !== 'start' && r.kind !== 'session' && typeof r.from === 'string') { e.from = r.from; e.at = r.at; }
    if (r.kind === 'start' && typeof r.to === 'string') e.to = r.to;
    byId.set(r.id, e);
  }
  return [...byId.values()];
}
// The sessions that ran through `samlify` since `sinceMs` (the SessionStart hook notes each one).
export function readSessions(dir, sinceMs) {
  const out = new Set();
  let text = '';
  try { text = fs.readFileSync(ledgerOf(dir), 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    try { const r = JSON.parse(line); if (r?.kind === 'session' && r.at >= sinceMs && typeof r.session === 'string') out.add(r.session); } catch { /* skip */ }
  }
  return out;
}
