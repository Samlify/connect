/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The session Claude Code is in right now, read from its own record (the transcript_path a hook is given), for the
// a save: how big the session's context is (Claude Code's own counts of its last answer), how many messages the
// person typed in it, whether the last turn has ended, and whether the model, effort and mode are still what they were
// at the start (the next session starts with the person's launch settings, so a change made inside the session would be
// lost: then it does not save). Reads only what was appended since the last read when a cache file is given.
//
// Every field that cannot be read leaves `ok` false: a check that cannot count says no.

import fs from 'node:fs';
import { linesFrom, isPrompt } from './history.mjs';
import { COPY } from './continued.mjs';

export const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '');

const TURN_OVER = new Set(['end_turn', 'stop_sequence']);
const count = (n) => Number.isSafeInteger(n) && n >= 0;

const fresh = () => ({ offset: 0, prompts: 0, first: null, base: null, size: null, ended: false, model: [null, null], effort: [null, null], perm: [null, null], mode: [null, null], background: false, helpers: {}, asked: {}, bad: false });

// Helpers (Claude Code's Agent, Task and SendMessage) are tracked one by one: a helper started or resumed in the
// background is running until its task notification says it ended. In a terminal Claude Code sends every helper to the
// background, also when run_in_background is false (2.1.335, 6 Dec 2026), and a save while one is running loses its
// report (shop-long run 709). A start whose helper cannot be named counts as background for good.
const HELPER = new Set(['Agent', 'Task', 'SendMessage']);
const TASK_DONE = /<status>\s*(completed|failed|killed|stopped|cancelled|canceled|error|timeout)\s*<\/status>/;

function helperResult(s, d) {
  const blocks = Array.isArray(d.message?.content) ? d.message.content : [];
  for (const b of blocks) {
    if (b?.type !== 'tool_result' || !s.asked[b.tool_use_id]) continue;
    delete s.asked[b.tool_use_id];
    const r = d.toolUseResult;
    if (!r || typeof r !== 'object' || b.is_error) continue; // refused: nothing started
    const id = r.isAsync === true ? r.agentId : r.success === true ? r.pin?.id : null;
    if (r.isAsync === false && r.success !== true) continue; // ran inside the turn and is done
    if (typeof id === 'string' && id) s.helpers[id] = true; else s.background = true;
  }
  const text = typeof d.message?.content === 'string' ? d.message.content : '';
  if (text.startsWith('<task-notification>') && TASK_DONE.test(text)) {
    const id = /<task-id>([^<]+)<\/task-id>/.exec(text)?.[1];
    if (id) delete s.helpers[id];
  }
}

function note(pair, v) {
  if (v === undefined || v === null) return;
  if (pair[0] === null) pair[0] = v;
  pair[1] = v;
}

function step(s, line) {
  if (!line.includes('"type"')) return;
  let d;
  try { d = JSON.parse(line); } catch { return; }
  // A line a save copied into this record (continued.mjs) belongs to the session before it.
  if (!d || d.isSidechain || d[COPY]) return;
  // After a boundary (Claude Code's own summary, or a save's) the session's context starts again: the prompts, the size and
  // the first message are counted from here. Settings and work left in the background go on.
  if (d.type === 'system' && d.subtype === 'compact_boundary') {
    Object.assign(s, { prompts: 0, first: null, base: null, size: null, ended: false });
    return;
  }
  if (d.type === 'permission-mode') return note(s.perm, String(d.permissionMode ?? ''));
  if (d.type === 'mode') return note(s.mode, String(d.mode ?? ''));
  if (d.type === 'user') {
    helperResult(s, d);
    // The editor extension's Claude Code writes no permission-mode lines; each message it records has the mode
    // instead (2.1.334, 2 Dec 2026). The terminal's have it too, the same as its permission-mode lines.
    if (typeof d.permissionMode === 'string' && d.permissionMode) note(s.perm, d.permissionMode);
    if (isPrompt(d)) {
      s.prompts += 1;
      if (s.first === null) s.first = textOf(d.message.content);
    }
    s.ended = false;
    return;
  }
  if (d.type !== 'assistant' || !d.message) return;
  const m = d.message;
  if (m.model === '<synthetic>') return; // Claude Code's stand-in answer, written on resume: no model, no count
  const blocks = Array.isArray(m.content) ? m.content : [];
  for (const b of blocks) if (b?.type === 'tool_use' && HELPER.has(b.name) && typeof b.id === 'string') s.asked[b.id] = true;
  if (blocks.some((b) => b?.type === 'tool_use' && b.input && !HELPER.has(b.name) && (b.input.run_in_background === true || b.name === 'Monitor'))) s.background = true;
  s.ended = TURN_OVER.has(m.stop_reason) && !blocks.some((b) => b?.type === 'tool_use');
  note(s.model, d.requestedModel ?? m.model);
  note(s.effort, d.effort);
  const u = m.usage;
  if (u) {
    const parts = [u.input_tokens, u.cache_read_input_tokens ?? 0, u.cache_creation_input_tokens ?? 0];
    if (!parts.every(count)) { s.bad = true; return; }
    s.size = { input: parts[0], cacheRead: parts[1], cacheWrite: parts[2] };
    if (s.base === null) s.base = parts[0] + parts[1] + parts[2];
  }
}

function loadCache(file, path) {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (c && c.path === path && Number.isSafeInteger(c.state?.offset)) return c.state;
  } catch { /* none yet */ }
  return null;
}

// { ok, prompts, first, tokens, base, size, ended, same, background } for the transcript `path`.
export function sessionNow(path, { cache } = {}) {
  if (typeof path !== 'string' || !path) return { ok: false };
  let s = (cache && loadCache(cache, path)) || fresh();
  s.helpers ??= {}; s.asked ??= {}; // a cache from before helpers were tracked
  let size;
  try { size = fs.statSync(path).size; } catch { return { ok: false }; }
  if (size < s.offset) s = fresh(); // the file was replaced: read it again
  for (;;) {
    const got = linesFrom(path, s.offset);
    got.lines.forEach((l) => step(s, l));
    if (got.end === s.offset && got.more) return { ok: false }; // a line it cannot step over
    s.offset = got.end;
    if (!got.more) break;
  }
  if (cache) {
    try { fs.writeFileSync(cache + '.tmp', JSON.stringify({ path, state: s }), { mode: 0o600 }); fs.renameSync(cache + '.tmp', cache); } catch { /* read again next time */ }
  }
  const same = s.model[0] !== null && s.model[0] === s.model[1] && s.effort[0] !== null && s.effort[0] === s.effort[1]
    && s.perm[0] !== null && s.perm[0] === s.perm[1] && s.mode[0] === s.mode[1];
  const tokens = s.size ? s.size.input + s.size.cacheRead + s.size.cacheWrite : null;
  const ok = !s.bad && count(tokens) && count(s.base) && s.prompts > 0;
  return { ok, prompts: s.prompts, first: s.first, tokens, base: s.base, size: s.size, ended: s.ended, same,
    background: s.background || Object.keys(s.helpers).length > 0 };
}
