/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The note the next session starts with. Open side: it reads the session's own record from Claude Code's folder, hands
// the lines to the closed core (src/core-box.mjs, a locked box with no access to files or the network), and puts the
// core's text through redact() before it goes anywhere, then cuts it to the length Samlify's server gave.

import { linesFrom, OWN_MARK } from './history.mjs';
import { redact } from './redact.mjs';
import { COPY, TAIL_ID } from './continued.mjs';
import { core } from './core-box.mjs';

const clip = (s, n) => { const t = String(s ?? '').trim(); return t.length <= n ? t : t.slice(0, n - 1).trimEnd() + '…'; };

// Every line of `file`, oldest first.
function linesOf(file) {
  const all = [];
  for (let from = 0; ;) {
    const got = linesFrom(file, from);
    all.push(...got.lines);
    if (!got.more || got.end === from) break;
    from = got.end;
  }
  return all;
}

// The note, at most `span.chars` characters, redacted. `span` comes from Samlify's server: { asks, turns, chars }.
// `from`: the old session's id; `passages`: the recall hits for the new message; `cwd` shortens the file paths.
export function sessionNote(file, { span, from, passages = [], cwd = '' }) {
  const opts = { span, from, passages, cwd, ownMark: OWN_MARK, copy: COPY, tailId: TAIL_ID };
  return clip(redact(core()('note', JSON.stringify(opts), linesOf(file).join('\n'))), span.chars);
}
