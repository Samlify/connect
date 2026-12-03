/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The one saving engine both front parts share: the `samlify` command in the terminal (wrap.mjs) and the editor
// wrapper for the Claude Code extension in VS Code and Cursor (stream.mjs). A hook asks to save (hook.mjs, pace.mjs);
// the front part takes the request and calls prepareSave, which makes every check and writes everything the next session
// needs (the continued record or the note) before the front part ends the old claude. How the old one ends and
// the next one starts is the front part's own business.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { continueSession } from './continued.mjs';
import { claudeHome } from './history.mjs';
import { configDir } from './device.mjs';
import { checkOf, claudeVersion } from './guard.mjs';
import { redact } from './redact.mjs';
import { hashOf, writeRun, readRun, isStopped, stopSaving, answer, writeNote, inTime } from './pace.mjs';

// After a save the earlier conversation stays on screen to scroll back to (continued.mjs); SAMLIFY_LINKED_HISTORY=0
// turns that off (then only the new part is drawn, as before 2 Dec 2026).
export const HISTORY_ENV = 'SAMLIFY_LINKED_HISTORY';

// Whether `pid` runs under `ancestor` (the hook that asked is a child of this claude, not of another one).
export function under(pid, ancestor) {
  let p = Number(pid);
  for (let i = 0; i < 8 && Number.isSafeInteger(p) && p > 1; i++) {
    if (p === ancestor) return true;
    const r = spawnSync('ps', ['-o', 'ppid=', '-p', String(p)], { encoding: 'utf8' });
    if (r.status !== 0) return false;
    p = Number(String(r.stdout).trim());
  }
  return false;
}

// The record a save may continue: Claude Code's own, CLAUDE_CONFIG_DIR/projects/<folder>/<session>.jsonl.
function recordOf(req, env) {
  const file = typeof req.transcript === 'string' ? path.resolve(req.transcript) : '';
  return file && path.dirname(path.dirname(file)) === path.resolve(claudeHome(env), 'projects') ? file : null;
}

// Everything the next session needs, written before claude is asked to end: nothing can fail after it. Returns null
// (the hook already answered no) or the save: { id, prompt, started, record, continued, commit, clear, args, noteFile }.
// `passed`: the hashes of the messages this run passed on (changed here); `seq`: the number of this note file;
// `argsOf(continued, prompt)`: the arguments the next claude starts with.
export function prepareSave({ req, dir, env, bin, childPid, passed, seq, ledger, argsOf }) {
  const no = (stop) => { if (stop) stopSaving(dir); answer(dir, req.id, false); return null; };
  if (isStopped(dir)) return no(false);
  if (typeof req.prompt !== 'string' || !req.prompt.trim() || typeof req.note !== 'string' || !req.note.trim()) return no(false);
  // A message is passed on once: the same one asking again means a loop, and saving stops for this run.
  if (passed.includes(hashOf(req.prompt))) return no(true);
  if (req.wasPassed === true && !(Number.isSafeInteger(req.turns) && Number.isSafeInteger(req.minTurns) && req.turns >= req.minTurns)) return no(true);
  if (!inTime(req) || !under(req.pid, childPid)) return no(false);
  // First choice: the same conversation goes on (continued.mjs, a new record); else a new session with the note.
  const record = recordOf(req, env);
  // Only on a Claude Code that passed the update check (guard.mjs), both the one that wrote the record and the
  // one that starts next; else the new session with the note.
  const good = (v) => checkOf(v, configDir(env)) === 'good';
  const accept = (v) => good(v) && good(claudeVersion(bin, env, 3000));
  const continued = record ? continueSession({ file: record, from: req.from, size: req.size, note: redact(req.note), linked: env[HISTORY_ENV] !== '0', accept }) : null;
  let file;
  try { file = writeNote(dir, seq, { id: req.id, prompt: req.prompt, note: req.note, from: req.from ?? null, continued }); } catch (err) {
    if (continued) try { fs.rmSync(path.join(path.dirname(record), `${continued}.jsonl`), { force: true }); } catch { /* left as an unused record */ }
    throw err;
  }
  // The ending session's history sync waits for its next end: Claude Code would hold the exit for it.
  try { fs.writeFileSync(path.join(dir, 'saving'), ''); } catch { /* the sync then runs, slower */ }
  const clear = () => { try { fs.rmSync(path.join(dir, 'saving'), { force: true }); } catch { /* fine */ } };
  passed.push(hashOf(req.prompt));
  try { writeRun(dir, { ...(readRun(dir) ?? {}), passed }); } catch { /* the next launch writes run.json again */ }
  // The save is owed once claude is asked to end (commit), counted before the next claude is shown.
  const commit = () => {
    ledger({ kind: 'save', id: req.id, from: req.from ?? null });
    if (continued) ledger({ kind: 'start', id: req.id, to: continued });
  };
  return { id: req.id, prompt: req.prompt, started: Number.isSafeInteger(req.started) ? req.started : null, record: continued ? path.join(path.dirname(record), `${continued}.jsonl`) : null, continued, commit, clear, args: argsOf(continued, req.prompt), noteFile: file };
}

// A save taken back before claude was asked to end: its message counts as not passed on. Returns `files()`, which
// removes the next session's record and note; the front part calls it once nothing reads them, then answers no.
export function takeBack(r, { dir, passed }) {
  passed.splice(passed.indexOf(hashOf(r.prompt)) >>> 0, 1);
  try { writeRun(dir, { ...(readRun(dir) ?? {}), passed }); } catch { /* the next launch writes run.json again */ }
  r.clear();
  return () => { for (const f of [r.record, r.noteFile]) if (f) try { fs.rmSync(f, { force: true }); } catch { /* left unused */ } };
}
