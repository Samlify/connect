/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The person's own Claude Code history on this computer, read where Claude Code writes it (its config folder,
// CLAUDE_CONFIG_DIR or ~/.claude, projects/<folder>/<session>.jsonl), in two ways:
//   turnsSince(): the typed messages and Claude's text answers written since the last sync, for the person's own
//     library on this computer (library.mjs; it never leaves the computer). Tool calls, tool output, thinking, side agents and commands are left out,
//     and what looks like a secret is removed (redact.mjs).
//   usageOf(): Claude Code's own token counts per session, for the saving line (saving.mjs). Counts only.
// Reads only what was appended since the last run (a byte offset per file), so a run costs what is new.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redact } from './redact.mjs';
import { COPY } from './continued.mjs';
import { exclusions, excluded } from './off.mjs';

// readMax: the most of one file read at a time, so memory stays small whatever the size of a session file.
export const SYNC = Object.freeze({ chunk: 2000, perRun: 400, maxDays: 30, minChars: 12, readMax: 4 * 1024 * 1024 });
// Recall's own context, as Claude Code records it, never goes back into the library.
export const OWN_MARK = 'From your Samlify history';

// The day of `at` on this computer's clock (YYYY-MM-DD), not the UTC day: 00:30 in Stockholm is that day, not the one before.
export const localDay = (at) => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

export function claudeHome(env = process.env) {
  return env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

// The session files written in the window, newest first (what is recent is what is asked about).
export function transcriptFiles(env = process.env, sinceMs = 0) {
  const root = path.join(claudeHome(env), 'projects');
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return []; }
  const out = [];
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(path.join(root, d.name)); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue;
      const f = path.join(root, d.name, n);
      try { const m = fs.statSync(f).mtimeMs; if (m >= sinceMs) out.push([f, m]); } catch { /* gone meanwhile */ }
    }
  }
  return out.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([f]) => f);
}

// The complete lines of `file` from byte `from`, at most SYNC.readMax bytes of it: { lines, end, more } (end: the offset
// after the last complete line; more: the file goes on). A single line longer than readMax (a pasted image, say) is
// stepped over: its pieces are not JSON and are dropped by the reader.
export function linesFrom(file, from, max = SYNC.readMax) {
  let buf, size;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      size = fs.fstatSync(fd).size;
      if (size <= from) return { lines: [], end: size < from ? 0 : from, more: false };
      buf = Buffer.alloc(Math.min(size - from, max));
      fs.readSync(fd, buf, 0, buf.length, from);
    } finally { fs.closeSync(fd); }
  } catch { return { lines: [], end: from, more: false }; }
  const last = buf.lastIndexOf(10);
  if (last < 0) return buf.length === max ? { lines: [], end: from + buf.length, more: true } : { lines: [], end: from, more: false };
  return { lines: buf.subarray(0, last).toString('utf8').split('\n'), end: from + last + 1, more: from + last + 1 < size };
}

const textOf = (content) => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
};

// A message the person typed (not tool output on a user line, not a command or a hook's note).
export function isPrompt(d) {
  if (!d || d.type !== 'user' || d.isSidechain || d.isMeta || d.isCompactSummary) return false;
  const content = d.message?.content;
  if (Array.isArray(content) && content.some((b) => b?.type === 'tool_result')) return false;
  const text = textOf(content).trim();
  return !!text && !text.startsWith('<');
}

// One transcript line as a turn of the library, or null.
export function turnOf(line) {
  let d;
  try { d = JSON.parse(line); } catch { return null; }
  // A line a save copied into a continued record (continued.mjs) was synced from the old record already.
  if (!d || (d.type !== 'user' && d.type !== 'assistant') || d.isSidechain || d.isMeta || d[COPY]) return null;
  if (d.type === 'user' && !isPrompt(d)) return null;
  const text = textOf(d.message?.content).trim();
  if (text.length < SYNC.minChars || text.startsWith('<') || text.includes(OWN_MARK)) return null;
  const at = Date.parse(d.timestamp);
  if (!Number.isSafeInteger(at) || at <= 0) return null;
  const folder = typeof d.cwd === 'string' && d.cwd ? path.basename(d.cwd) : 'Claude Code';
  const session = typeof d.sessionId === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(d.sessionId) ? d.sessionId : '';
  return { at, source: `${folder.slice(0, 50)} · Claude Code · ${d.type === 'user' ? 'you' : 'Claude'}`, text: redact(text), cwd: d.cwd, session };
}

// A long turn as parts of at most SYNC.chunk characters, cut at line ends where it can.
export function chunks(text, size = SYNC.chunk) {
  const out = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = size;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut);
  }
  if (rest.trim()) out.push(rest.trim());
  return out.filter(Boolean);
}

// { items, offsets }: up to `limit` library items written since `offsets` ({ file: byte }), and the offsets after
// them. A file is read up to the last line whose items all fit, so nothing is skipped and nothing is sent twice; only a
// single turn of more than `limit` parts is cut to its first `limit`.
// A project excluded from Samlify (off.mjs) is read past: the offsets move on, and none of its text is kept.
export function turnsSince(offsets = {}, { env = process.env, now = Date.now(), limit = SYNC.perRun, ex = exclusions(env) } = {}) {
  const items = [];
  const files = transcriptFiles(env, now - SYNC.maxDays * 86_400_000);
  // Only files still in the window are remembered: the offsets file does not grow with every session ever held.
  const next = Object.fromEntries(files.filter((f) => Number.isSafeInteger(offsets[f])).map((f) => [f, offsets[f]]));
  // A line with no folder of its own counts as excluded once any project is (off.mjs excluded).
  const out = new Map();
  const isOut = (cwd) => (out.has(cwd) ? out.get(cwd) : out.set(cwd, excluded(cwd, ex)).get(cwd));
  for (const f of files) {
    if (items.length >= limit) break;
    const from = Number.isSafeInteger(next[f]) ? next[f] : 0;
    const { lines, end } = linesFrom(f, from);
    let at = from;
    let full = false;
    for (const line of lines) {
      let turn = turnOf(line);
      if (turn && isOut(turn.cwd)) turn = null;
      const parts = turn && turn.at >= now - SYNC.maxDays * 86_400_000 ? chunks(turn.text).map((text) => ({ at: turn.at, source: turn.source, text, session: turn.session })) : [];
      if (items.length + parts.length > limit) {
        full = true;
        if (items.length) break;
        // One turn longer than a whole run (a pasted log, say): its first `limit` parts are sent and the file moves on,
        // or the same line would stop this file for good.
        items.push(...parts.slice(0, limit));
        at += Buffer.byteLength(line, 'utf8') + 1;
        break;
      }
      items.push(...parts);
      at += Buffer.byteLength(line, 'utf8') + 1;
    }
    next[f] = full ? at : end;
  }
  return { items, offsets: next };
}

// Claude Code's own token counts this window: Map(sessionId -> { tokens, prompts, days: Set('YYYY-MM-DD') }).
// One assistant message is written on several lines with the same usage: each message id counts once.
export function usageOf({ env = process.env, sinceMs }) {
  const sessions = new Map();
  const seen = new Set();
  const read = (line) => {
    if (!line.includes('"usage"') && !line.includes('"type":"user"')) return;
    let d;
    try { d = JSON.parse(line); } catch { return; }
    const at = Date.parse(d?.timestamp);
    if (!d || d.isSidechain || d[COPY] || !Number.isFinite(at) || at < sinceMs || typeof d.sessionId !== 'string') return;
    const s = sessions.get(d.sessionId) ?? { tokens: 0, prompts: 0, days: new Set() };
    if (d.type === 'assistant' && d.message?.usage) {
      const id = d.message.id ?? d.uuid;
      if (seen.has(id)) return;
      seen.add(id);
      const u = d.message.usage;
      const parts = [u.input_tokens, u.cache_creation_input_tokens ?? 0, u.cache_read_input_tokens ?? 0, u.output_tokens];
      // A count that does not read is not a zero: the message is left out, and so is the line.
      if (!parts.every((n) => Number.isSafeInteger(n) && n >= 0)) return;
      s.tokens += parts.reduce((x, y) => x + y, 0);
    } else if (isPrompt(d)) {
      s.prompts += 1;
    } else return;
    s.days.add(localDay(at));
    sessions.set(d.sessionId, s);
  };
  for (const f of transcriptFiles(env, sinceMs)) {
    // A file is read SYNC.readMax at a time, never whole.
    for (let from = 0; ;) {
      const got = linesFrom(f, from);
      got.lines.forEach(read);
      if (!got.more || got.end === from) break;
      from = got.end;
    }
  }
  return sessions;
}
