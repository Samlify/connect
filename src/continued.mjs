/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The record the next session is resumed from. Open side: it checks and reads the old record (Claude Code's own file,
// never changed), hands the text to the closed core (src/core-box.mjs, a locked box with no access to files or the
// network), gives the new lines their random ids, and writes them as a NEW record next to the old one, never over an
// existing file. Anything not as expected, and it returns null: the next session then starts with the note alone.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { core } from './core-box.mjs';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The most of an old record read: past this it costs more than it is worth while the person waits.
const MAX_BYTES = 50 * 1024 * 1024;
export const SUMMARY_HEAD = 'This session continues an earlier part of the same conversation; the record above is kept for the person to scroll back through. The note below was written by a script from that record.';

// Every copied line has this mark, so Samlify's own readers (the library sync, the saving line) count it once, in
// the old record, and never again in the copy.
export const COPY = 'samlifyCopy';
// The end of a message id in the last turn's copy.
export const TAIL_ID = '_samlify';

// Writes the next record next to `file` (the old session's record) from its first `size` bytes, with `note`. Returns the
// new session id, or null. `keep`: how many of the last turns are kept word for word. `linked`: the earlier conversation
// stays on screen to scroll back to. `accept(version)`: whether the Claude Code version that wrote the record may be
// continued (guard.mjs); no, and null.
export function continueSession({ file, from, size, note, keep = 1, linked = false, now = Date.now(), accept = () => true }) {
  try {
    if (typeof from !== 'string' || !ID.test(from) || typeof file !== 'string' || !path.isAbsolute(file)) return null;
    if (path.basename(file) !== `${from}.jsonl` || typeof note !== 'string' || !note.trim()) return null;
    const st = fs.lstatSync(file);
    if (!st.isFile() || !Number.isSafeInteger(size) || size <= 0 || size > st.size || size > MAX_BYTES) return null;
    const buf = Buffer.alloc(size);
    const fd = fs.openSync(file, 'r');
    try { if (fs.readSync(fd, buf, 0, size, 0) !== size) return null; } finally { fs.closeSync(fd); }
    const text = buf.toString('utf8');
    const cut = text.lastIndexOf('\n');
    if (cut < 0) return null;
    const id = crypto.randomUUID();
    // The core names each new line `${salt}` and six digits; they become random ids here.
    const salt = `s${crypto.randomBytes(16).toString('hex')}`;
    const opts = { from, note, keep, linked, now, id, salt, copy: COPY, tailId: TAIL_ID, head: SUMMARY_HEAD };
    const r = core()('continued', JSON.stringify(opts), text.slice(0, cut));
    if (!r || typeof r.out !== 'string' || !accept(r.version)) return null;
    const ids = [];
    const out = r.out.replace(new RegExp(`${salt}(\\d{6})`, 'g'), (_, n) => (ids[Number(n)] ??= crypto.randomUUID()));
    if (out.includes(salt)) return null;
    const target = path.join(path.dirname(file), `${id}.jsonl`);
    const tmp = `${target}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, out, { mode: 0o600, flag: 'wx' });
      fs.linkSync(tmp, target); // never over an existing record
    } finally { fs.rmSync(tmp, { force: true }); }
    return id;
  } catch { return null; }
}
