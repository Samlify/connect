/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// What this computer sent Samlify, for `samlify-connect sent` (3 December 2026). Every request is written here before
// it goes: the address and exactly the body that is sent, nothing else. When the line cannot be written, the request is
// not sent (noteSent throws and every caller stops). Two files of at most 64 KB each (the newest and the one before),
// readable only by this user.

import fs from 'node:fs';
import path from 'node:path';
import { configDir } from './device.mjs';

export const SENT_CAP = 64 * 1024;
const fileOf = (dir, n = '') => path.join(dir, `sent${n}.log`);

// url: the whole address; body: the exact string sent, or null when there is none (an update check). Throws on any
// failure, so the caller sends nothing.
export function noteSent(url, body, dir = configDir()) {
  if (typeof url !== 'string' || (body !== null && typeof body !== 'string')) throw new Error('sent');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = fileOf(dir);
  try { if (fs.lstatSync(f).size > SENT_CAP) fs.renameSync(f, fileOf(dir, '.1')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const c = fs.constants;
  const fd = fs.openSync(f, c.O_WRONLY | c.O_APPEND | c.O_CREAT | (c.O_NOFOLLOW ?? 0), 0o600);
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('sent');
    fs.fchmodSync(fd, 0o600);
    const line = Buffer.from(JSON.stringify({ at: Date.now(), url, body }) + '\n');
    if (fs.writeSync(fd, line) !== line.length) throw new Error('sent');
  } finally { fs.closeSync(fd); }
}

export function readSent(dir = configDir()) {
  const out = [];
  for (const f of [fileOf(dir, '.1'), fileOf(dir)]) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const l of text.split('\n')) { try { const e = JSON.parse(l); if (typeof e?.url === 'string') out.push(e); } catch { /* a cut line */ } }
  }
  return out;
}

const KIND = [[/save$/, 'Save decision'], [/plan$/, 'Is the plan active?'], [/pair$/, 'Connect this computer'], [/session$/, 'Start sign-in'],
  [/poll$/, 'Sign-in done?'], [/json$/, 'Update check'], [/tgz$/, 'Update download'], [/zip$/, 'Menu bar app download'], [/usage$/, 'Usage numbers']];

export function sentLines(entries, { all = false } = {}) {
  if (!entries.length) return ['Nothing sent to Samlify yet.'];
  // The same request again and again (the sign-in check) shows once, with how often.
  const g = [];
  for (const e of entries) { const p = g.at(-1); if (p?.url === e.url && p.body === e.body) p.n++; else g.push({ ...e, n: 1 }); }
  const shown = all ? g : g.slice(-40);
  const out = [`Sent to Samlify from this computer, oldest first${shown.length < g.length ? ' (the newest 40; all: sent --all)' : ''}:`];
  for (const e of shown) {
    const at = new Date(e.at);
    out.push('', `${Number.isFinite(at.getTime()) ? at.toLocaleString('sv-SE') : '?'}  ${KIND.find(([re]) => re.test(e.url))?.[1] ?? 'Request'}${e.n > 1 ? ` (${e.n} times)` : ''}`, `  to ${e.url}`);
    let b;
    try { b = JSON.parse(e.body); } catch { b = e.body; }
    const flat = (v, k) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v).forEach(([x, y]) => flat(y, k ? `${k}.${x}` : x)) : out.push(`  ${k} ${JSON.stringify(v)}`));
    if (e.body === null) out.push('  (no body)');
    else if (b && typeof b === 'object' && !Object.keys(b).length) out.push('  (empty body)');
    else flat(b, '');
  }
  out.push('', 'Headers add the program name and, on signed calls, the time, a signature and (once connected) the token. Nothing else.');
  return out;
}
