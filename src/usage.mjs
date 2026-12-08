/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The numbers Samlify sees of this computer's use (William, 2 December 2026: "data is everything", and drop-off must show
// within days). Numbers and versions only, never text, a path or a name; each payload is built from named numbers, so
// nothing else can ride along. Every send is signed (engine.post) and runs in the background; a failure is silent and
// waits for the next turn, it never blocks a session.
//   setup    once, after setup finished: Connect's version and the operating system
//   active   at a session start, at most once an hour: Connect's version, sessions started and messages sent since the
//            last ping that went out
//   saving   from the history sync, at most every 6 hours: the saving numbers of the last 7 days and of the day so far
//   limits   from the history sync, at most every 6 hours: when the person's Claude week and five-hour window reset
//            (epoch seconds) and how much of each is used (0-100), as Claude Code reported them (limits.mjs), and the
//            computer's offset from UTC in minutes, so the weekly email can go at 8 in the morning there. A kind of its
//            own, so a server that does not know it yet refuses only this one and every other report goes on as before.

import fs from 'node:fs';
import path from 'node:path';
import { configDir } from './device.mjs';
import { meterOf } from './saving.mjs';
import { readCheck } from './guard.mjs';
import { windowsOf } from './limits.mjs';

export const USAGE_PATH = '/account/api/connect/usage';
export const ACTIVE_GAP_MS = 3600_000;
export const SAVING_GAP_MS = 6 * 3600_000;
export const LIMITS_GAP_MS = 6 * 3600_000;
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;
const VERSION = { test: (v) => typeof v === 'string' && VERSION_RE.test(v) };
const COUNT_MAX = 1e6, TOKENS_MAX = 1e13;
const whole = (n, max) => (Number.isSafeInteger(n) && n >= 0 && n <= max ? n : null);

const stateFile = (dir) => path.join(dir, 'usage.json');
export const readState = (dir) => { try { const s = JSON.parse(fs.readFileSync(stateFile(dir), 'utf8')); return s && typeof s === 'object' ? s : {}; } catch { return {}; } };
// One writer at a time (8 Dec 2026): hook, ping and sync each read, change and write this file; without a lock one wrote
// back an old read and another's note was lost (the active ping went twice). A lock left by a dead writer is taken once
// stale; one not had in LOCK_WAIT_MS writes nothing (false).
const LOCK_WAIT_MS = 1000, LOCK_STALE_MS = 5000;
function withLock(dir, fn) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = path.join(dir, 'usage.lock'), end = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try { fs.closeSync(fs.openSync(lock, 'wx', 0o600)); break; } catch (e) { if (e?.code !== 'EEXIST') throw e; }
    let age;
    try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch { continue; } // gone meanwhile: try again at once
    // Stale also when its time is far ahead or does not read (NaN): a clock set back must not hold the file shut.
    if (!(Math.abs(age) <= LOCK_STALE_MS)) fs.rmSync(lock, { force: true });
    else if (Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    else throw 0;
  }
  try { return fn(); } finally { fs.rmSync(lock, { force: true }); }
}
// change(state): the patch, or null for none. Under the lock, so a check and its note are one step (two pings cannot
// both find the hour due). true only when written.
export function updateState(dir, change) {
  try {
    return withLock(dir, () => {
      const patch = change(readState(dir));
      if (!patch) return false;
      // Whole or not at all: a reader never sees half a file.
      const tmp = `${stateFile(dir)}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ ...readState(dir), ...patch }), { mode: 0o600 });
      fs.renameSync(tmp, stateFile(dir));
      return true;
    });
  } catch { return false; }
}
export const noteState = (dir, patch) => updateState(dir, () => patch);
// The note `key` set to now, only when it is `gap` old or more (due): the claim of a report that goes at most that often.
const claim = (dir, key, gap, now) => updateState(dir, (st) => (due(st[key], gap, now) ? { [key]: now } : null));
// Due when the last try is `gap` ago or more, or none reads. A time in the future (a clock set back) is due too.
export const due = (at, gap, now) => !(Number.isFinite(at) && at <= now && now - at < gap);

// ---------- what Samlify last said of the account ----------

// Recall runs on the computer (library.mjs) and asks Samlify nothing, so it reads what Samlify said the last time it
// answered this computer (engine.mjs onAccess): 'ok' (any 2xx), 'plan' (402: the plan is not active) or 'removed' (this
// computer was removed). Only the word and the time are kept. No note yet is not a refusal. A session start asks again
// in the background (bin: ping) when the note is an hour old, or 5 minutes when it was not ok (a person who just paid
// should not wait long); the ask is PLAN_PATH with an empty body.
export const PLAN_PATH = '/account/api/connect/plan';
const ACCESS = new Set(['ok', 'plan', 'removed']);
const accessOf = (dir) => { const s = readState(dir); return ACCESS.has(s.access) ? s : null; };
// Written when it changed or is a minute old, not at every answer: the save call answers at every prompt.
export function noteAccess(state, { dir = configDir(), now = Date.now() } = {}) {
  const s = accessOf(dir);
  if (ACCESS.has(state) && (s?.access !== state || due(s.accessAt, 60_000, now))) noteState(dir, { access: state, accessAt: now });
}
export const planOff = (dir = configDir()) => accessOf(dir)?.access === 'plan';
export const removedNow = (dir = configDir()) => accessOf(dir)?.access === 'removed';
export function planDue({ dir = configDir(), now = Date.now() } = {}) {
  const s = accessOf(dir);
  return !s || due(s.accessAt, s.access === 'ok' ? 3600_000 : 5 * 60_000, now);
}

// ---------- payloads: named numbers only ----------

export function setupPayload(client, os = process.platform) {
  return VERSION.test(client) && ['darwin', 'linux', 'win32'].includes(os) ? { event: 'setup', client, os } : null;
}
export function activePayload(client, sessions, messages) {
  const s = whole(sessions, COUNT_MAX), m = whole(messages, COUNT_MAX);
  return VERSION.test(client) && s !== null && m !== null ? { event: 'active', client, sessions: s, messages: m } : null;
}
// From two meterOf results (the last 7 days, the day so far). null when either did not count (saves null) or a number
// does not read: nothing is sent rather than a wrong number.
export function savingPayload(client, claude, week, day) {
  if (!VERSION.test(client) || !week || !day) return null;
  const n = {
    // Neutral names since 0.5.1 (the body is shown by `samlify-connect sent` and the code is public): without is what the
    // work would have used without Samlify, saves how many times it saved.
    used: whole(week.used, TOKENS_MAX), without: whole(week.would, TOKENS_MAX), measured: whole(week.measured, COUNT_MAX), saves: whole(week.saves, COUNT_MAX),
    day_used: whole(day.used, TOKENS_MAX), day_without: whole(day.would, TOKENS_MAX), day_measured: whole(day.measured, COUNT_MAX), day_saves: whole(day.saves, COUNT_MAX),
  };
  if (Object.values(n).includes(null)) return null;
  const t = week.times;
  const times = typeof t === 'number' && Number.isFinite(t) && t >= 0 && t <= 1000 ? Math.round(t * 1000) / 1000 : null;
  return { event: 'saving', client, claude: VERSION.test(claude) ? claude : null, ...n, times };
}

// From windowsOf: each window's reset (epoch seconds, 2020 to 2100) and use (0-1000), whole numbers, null for a window
// not known; and the offset from UTC in minutes (-840 to 840). null when the week is not known: nothing to send.
const resetOf = (v) => (Number.isSafeInteger(v) && v >= 1_577_836_800 && v <= 4_102_444_800 ? v : null);
export function limitsPayload(client, windows, tzOffsetMin) {
  if (!VERSION.test(client) || !windows) return null;
  const pair = (w) => {
    if (!w) return [null, null];
    const r = resetOf(w.resets_at), u = whole(Math.min(100, Number(w.used)), 100); // the server takes 0 to 100; above 100 is sent as 100
    return r !== null && u !== null ? [r, u] : [null, null];
  };
  const [weekReset, weekUsed] = pair(windows.seven_day);
  const [hourReset, hourUsed] = pair(windows.five_hour);
  const tz = Number.isSafeInteger(tzOffsetMin) && tzOffsetMin >= -840 && tzOffsetMin <= 840 ? tzOffsetMin : null;
  if (weekReset === null || tz === null) return null;
  return { event: 'limits', client, seven_day_resets_at: weekReset, seven_day_used_pct: weekUsed, five_hour_resets_at: hourReset, five_hour_used_pct: hourUsed, tz_offset_min: tz };
}

// ---------- activity: one line per session start and per message, counted at the ping ----------

const logFile = (dir) => path.join(dir, 'activity.log');
// 's' at a session start, 'm' at a message. One append; never throws.
export function noteActivity(kind, dir = configDir()) {
  if (kind !== 's' && kind !== 'm') return;
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.appendFileSync(logFile(dir), kind, { mode: 0o600 }); } catch { /* one count less */ }
}
export const activeDue = ({ dir = configDir(), now = Date.now() } = {}) => due(readState(dir).active, ACTIVE_GAP_MS, now);

// The ping: the log moves aside first (what is written meanwhile counts next time), and the parts aside are deleted only
// once the server took them, so a failed ping sends them with the next one.
export async function sendActive({ engine, client, dir = configDir(), now = Date.now() }) {
  if (!claim(dir, 'active', ACTIVE_GAP_MS, now)) return false;
  try { fs.renameSync(logFile(dir), path.join(dir, `activity.${now}.sending`)); } catch { /* nothing new */ }
  let parts = [];
  try { parts = fs.readdirSync(dir).filter((f) => /^activity\.\d+\.sending$/.test(f)).map((f) => path.join(dir, f)); } catch { return false; }
  let text = '';
  for (const f of parts) { try { text += fs.readFileSync(f, 'utf8'); } catch { /* counted next time */ } }
  const body = activePayload(client, (text.match(/s/g) ?? []).length, (text.match(/m/g) ?? []).length);
  if (!body) return false;
  await engine.post(USAGE_PATH, body);
  for (const f of parts) fs.rmSync(f, { force: true });
  return true;
}

// ---------- setup and saving, from the history sync ----------

const setupMark = (dir) => path.join(dir, 'setup.pending');
export function noteSetup(dir = configDir()) {
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(setupMark(dir), '', { mode: 0o600 }); } catch { /* not counted */ }
}
// Tried once: the mark goes before the call, so a refused or failed setup event is never sent in a loop.
export async function sendSetup({ engine, client, dir = configDir() }) {
  try { fs.rmSync(setupMark(dir)); } catch { return false; }
  const body = setupPayload(client);
  if (!body) return false;
  await engine.post(USAGE_PATH, body);
  return true;
}

export async function sendSaving({ engine, client, env = process.env, dir = configDir(env), now = Date.now(), week = null }) {
  if (!claim(dir, 'saving', SAVING_GAP_MS, now)) return false;
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const w = week ?? meterOf({ env, now, dir });
  const d = meterOf({ env, now, dir, since: midnight.getTime() });
  const body = savingPayload(client, readCheck(dir).last?.version, w, d);
  if (!body) return false;
  await engine.post(USAGE_PATH, body);
  return true;
}

// Only when a week is known: nothing is sent, and the gap does not start, until Claude Code has reported one.
export async function sendLimits({ engine, client, env = process.env, dir = configDir(env), now = Date.now() }) {
  if (!due(readState(dir).limits, LIMITS_GAP_MS, now)) return false;
  const body = limitsPayload(client, windowsOf(dir, now), -new Date(now).getTimezoneOffset());
  if (!body || !claim(dir, 'limits', LIMITS_GAP_MS, now)) return false;
  await engine.post(USAGE_PATH, body);
  return true;
}

// What `sync` runs after sending history: the setup event when one waits, then the saving and the Claude week when
// they are due. Never throws.
export async function sendUsage(opts) {
  try { await sendSetup(opts); } catch { /* silent */ }
  try { await sendSaving(opts); } catch { /* silent */ }
  try { await sendLimits(opts); } catch { /* silent */ }
}
