/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// VS Code, Cursor and other VS Code builds: the Claude Code extension starts its claude through the program its setting
// claudeCode.claudeProcessWrapper names, as `<program> <its claude> <arguments>` (extension 2.1.334). Setup points that
// setting to a small launcher in Samlify's folder, which runs the editor front part (stream.mjs); uninstall takes the
// setting out again when it still points to Samlify. Nothing else in the editor's settings is touched: the file is
// edited where the setting is, comments and all, and the edit is only written when every other setting reads exactly
// as before.
//
// The launcher is a shell script, not the .mjs itself: the extension runs a path ending in .js or .mjs with its own
// JavaScript runtime and its claude as the script's first argument (measured with the Agent SDK it bundles, 2 Dec 2026),
// and an editor started from the Dock may not have node on its PATH. When Samlify's copy is gone, the launcher runs the
// editor's claude directly, so the editor keeps working.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { configDir } from './device.mjs';

export const SETTING = 'claudeCode.claudeProcessWrapper';
export const LAUNCHER = 'samlify-ext';
const MARK = '# Samlify Connect: Claude Code in VS Code and Cursor';

// The user settings files of VS Code, VS Code Insiders, Cursor and Samlify's own VS Code build (Arbetsyta, the same
// layout) on this computer (only those that exist), then those of any other VS Code build (VSCodium, Windsurf,
// Antigravity and the like, 4 December 2026) that has the Claude Code extension: its extensions folder holds
// anthropic.claude-code, it has run there, or its settings already name claudeCode.
export const EDITOR_APPS = Object.freeze(['Code', 'Code - Insiders', 'Cursor', 'SamlifyArbetsytaIDE']);
const DATA = { VSCodium: '.vscode-oss' };
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
function hasClaudeCode(base, app, home) {
  const user = path.join(base, app, 'User');
  try { if (/"claudeCode\./.test(fs.readFileSync(path.join(user, 'settings.json'), 'utf8'))) return true; } catch { return false; }
  if (fs.existsSync(path.join(user, 'globalStorage', 'anthropic.claude-code'))) return true;
  const low = app.toLowerCase();
  return [path.join(base, app), ...[DATA[app], `.${low.replace(/ /g, '-')}`, `.${low.replace(/ /g, '')}`].filter(Boolean).map((d) => path.join(home, d))]
    .some((d) => { try { return fs.readdirSync(path.join(d, 'extensions')).some((n) => n.startsWith('anthropic.claude-code-')); } catch { return false; } });
}
export function editorSettingsFiles(env = process.env, platform = process.platform) {
  const home = env.HOME || os.homedir();
  const base = platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : platform === 'linux' ? (env.XDG_CONFIG_HOME || path.join(home, '.config')) : null;
  if (!base) return [];
  const file = (app) => path.join(base, app, 'User', 'settings.json');
  let others = [];
  try { others = fs.readdirSync(base).filter((a) => !EDITOR_APPS.includes(a)).sort(); } catch { /* none */ }
  return [...EDITOR_APPS.filter((a) => isFile(file(a))), ...others.filter((a) => isFile(file(a)) && hasClaudeCode(base, a, home))].map(file);
}

export const launcherPath = (dir = configDir()) => path.join(dir, LAUNCHER);

// Writes the launcher: node and the editor entry point as absolute paths, and plain claude when either is gone.
export function writeLauncher({ dir = configDir(), node = process.execPath, entry }) {
  if ([node, entry].some((p) => typeof p !== 'string' || !path.isAbsolute(p) || /["\\$`\n]/.test(p))) return null;
  const file = launcherPath(dir);
  const text = `#!/bin/sh\n${MARK}. The editor runs this with its own claude first.\nn="${node}"\ne="${entry}"\nif [ -x "$n" ] && [ -f "$e" ]; then exec "$n" "$e" "$@"; fi\nexec "$@"\n`;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o755 });
  fs.renameSync(tmp, file);
  return file;
}

// Whether a value of the setting is Samlify's launcher (this folder's, or one of ours elsewhere).
export function pointsToUs(value, dir = configDir()) {
  if (typeof value !== 'string' || !value) return false;
  if (path.resolve(value) === path.resolve(launcherPath(dir))) return true;
  if (path.basename(value) !== LAUNCHER) return false;
  try { return fs.readFileSync(value, 'utf8').includes(MARK); } catch (err) { return err?.code === 'ENOENT'; }
}

// ---------- JSON with comments, as VS Code writes settings ----------

// The top-level members of a settings text: [{ key, start, valueStart, valueEnd, comma }], with `open` and `close`
// the braces' positions. Throws on anything that is not one object.
export function scanSettings(text) {
  let i = 0;
  const n = text.length;
  const fail = () => { throw new Error('not settings'); };
  const space = () => {
    for (;;) {
      while (i < n && /\s/.test(text[i])) i++;
      if (text.startsWith('//', i)) { const e = text.indexOf('\n', i); i = e < 0 ? n : e + 1; continue; }
      if (text.startsWith('/*', i)) { const e = text.indexOf('*/', i + 2); if (e < 0) fail(); i = e + 2; continue; }
      return;
    }
  };
  const string = () => {
    if (text[i] !== '"') fail();
    const s = i++;
    while (i < n && text[i] !== '"') { if (text[i] === '\n') fail(); i += text[i] === '\\' ? 2 : 1; }
    if (i >= n) fail();
    i++;
    return JSON.parse(text.slice(s, i));
  };
  const value = () => {
    space();
    const c = text[i];
    if (c === '"') return string();
    if (c === '{' || c === '[') {
      const end = c === '{' ? '}' : ']';
      i++; space();
      if (text[i] === end) { i++; return; }
      for (;;) {
        if (c === '{') { string(); space(); if (text[i] !== ':') fail(); i++; }
        value(); space();
        if (text[i] === ',') { i++; space(); if (text[i] === end) { i++; return; } continue; }
        if (text[i] === end) { i++; return; }
        fail();
      }
    }
    const m = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 64));
    if (!m) fail();
    i += m[0].length;
  };
  space();
  if (text[i] !== '{') fail();
  const open = i++;
  const members = [];
  space();
  if (text[i] !== '}') {
    for (;;) {
      space();
      const start = i;
      const key = string();
      space(); if (text[i] !== ':') fail(); i++;
      space();
      const valueStart = i;
      value();
      const m = { key, start, valueStart, valueEnd: i, comma: -1 };
      members.push(m);
      space();
      if (text[i] === ',') { m.comma = i; i++; space(); if (text[i] === '}') break; continue; }
      if (text[i] === '}') break;
      fail();
    }
  }
  const close = i++;
  space();
  if (i !== n) fail();
  return { open, close, members };
}

// The settings as data: comments and trailing commas left out, then plain JSON.
export function readJsonc(text) {
  let out = '';
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '"') { let j = i + 1; while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1; out += text.slice(i, j + 1); i = j + 1; continue; }
    if (text.startsWith('//', i)) { const e = text.indexOf('\n', i); i = e < 0 ? text.length : e; continue; }
    if (text.startsWith('/*', i)) { const e = text.indexOf('*/', i + 2); i = e < 0 ? text.length : e + 2; continue; }
    if (c === ',') { let j = i + 1; for (;;) { while (j < text.length && /\s/.test(text[j])) j++; if (text.startsWith('//', j)) { const e = text.indexOf('\n', j); j = e < 0 ? text.length : e; continue; } if (text.startsWith('/*', j)) { const e = text.indexOf('*/', j + 2); j = e < 0 ? text.length : e + 2; continue; } break; } if (text[j] === '}' || text[j] === ']') { i++; continue; } }
    out += c; i++;
  }
  return JSON.parse(out);
}

const lineStart = (text, at) => text.lastIndexOf('\n', at - 1) + 1;
const indentOf = (text, members) => {
  if (!members.length) return '    ';
  const s = lineStart(text, members[0].start);
  const lead = text.slice(s, members[0].start);
  return /^[ \t]*$/.test(lead) && lead ? lead : '    ';
};

// The text with the setting set to `value` (added at the end when absent). null when it cannot be done safely.
export function withSetting(text, key, value) {
  const src = text.trim() ? text : '{}\n';
  let scan, before;
  try { scan = scanSettings(src); before = readJsonc(src); } catch { return null; }
  const same = scan.members.filter((m) => m.key === key);
  if (same.length > 1) return null;
  const json = JSON.stringify(value);
  let out;
  if (same.length === 1) out = src.slice(0, same[0].valueStart) + json + src.slice(same[0].valueEnd);
  else {
    const ind = indentOf(src, scan.members);
    const last = scan.members[scan.members.length - 1];
    // A trailing comma after the last setting stays the file's style, so taking ours out gives the same text back.
    const entry = `${ind}${JSON.stringify(key)}: ${json}${last && last.comma >= 0 ? ',' : ''}`;
    let t = src, close = scan.close;
    if (last && last.comma < 0) { t = t.slice(0, last.valueEnd) + ',' + t.slice(last.valueEnd); close += 1; }
    const after = last ? (last.comma >= 0 ? last.comma : last.valueEnd + 1) : scan.open;
    const nl = t.lastIndexOf('\n', close - 1);
    out = nl >= after ? t.slice(0, nl + 1) + entry + '\n' + t.slice(nl + 1) : t.slice(0, close) + '\n' + entry + '\n' + t.slice(close);
  }
  try {
    const got = readJsonc(out);
    const { [key]: mine, ...rest } = got;
    const { [key]: _old, ...was } = before;
    void _old;
    if (mine !== value || !isDeepStrictEqual(rest, was)) return null;
  } catch { return null; }
  return out;
}

// The text without the setting. null when it cannot be done safely; the same text when it is not there.
export function withoutSetting(text, key) {
  let scan, before;
  try { scan = scanSettings(text); before = readJsonc(text); } catch { return null; }
  const at = scan.members.findIndex((m) => m.key === key);
  if (at < 0) return text;
  if (scan.members.filter((m) => m.key === key).length > 1) return null;
  const m = scan.members[at];
  // From its line's start when only space is before it, to its comma, and the rest of the line when only space is left.
  let s = m.start;
  const ls = lineStart(text, s);
  if (/^[ \t]*$/.test(text.slice(ls, s))) s = ls;
  let e = m.comma >= 0 ? m.comma + 1 : m.valueEnd;
  const rest = /^[ \t]*\r?\n/.exec(text.slice(e));
  if (rest && s === ls) e += rest[0].length;
  let out = text.slice(0, s) + text.slice(e);
  // The last member: the comma before it goes too.
  if (m.comma < 0 && at > 0) { const p = scan.members[at - 1]; if (p.comma >= 0 && p.comma < s) out = out.slice(0, p.comma) + out.slice(p.comma + 1); }
  try {
    const got = readJsonc(out);
    const { [key]: _old, ...was } = before;
    void _old;
    if (Object.hasOwn(got, key) || !isDeepStrictEqual(got, was)) return null;
  } catch { return null; }
  return out;
}

function writeText(file, text) {
  const tmp = `${file}.samlify-tmp`;
  let mode = 0o644;
  try { mode = fs.statSync(file).mode & 0o777; } catch { /* new file */ }
  fs.writeFileSync(tmp, text, { mode });
  fs.renameSync(tmp, file);
}

// Points each editor's setting to the launcher, unless the person has a wrapper of their own there. [{ file, result }]
// with result 'set', 'kept' (already ours), 'theirs' (left as it is) or 'skipped' (could not be edited safely).
export function addEditors({ files = editorSettingsFiles(), launcher }) {
  return files.map((file) => {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return { file, result: 'skipped' }; }
    let current;
    try { current = text.trim() ? readJsonc(text)?.[SETTING] : undefined; } catch { return { file, result: 'skipped' }; }
    if (current === launcher) return { file, result: 'kept' };
    if (current !== undefined && current !== '' && !pointsToUs(current, path.dirname(launcher))) return { file, result: 'theirs' };
    const next = withSetting(text, SETTING, launcher);
    if (next === null) return { file, result: 'skipped' };
    try { writeText(file, next); } catch { return { file, result: 'skipped' }; }
    return { file, result: 'set' };
  });
}

// Takes the setting out of each editor's settings when it still points to Samlify. [{ file, result }]: 'removed',
// 'none' (not ours or not there) or 'skipped'.
export function removeEditors({ files = editorSettingsFiles(), dir = configDir() } = {}) {
  return files.map((file) => {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return { file, result: 'skipped' }; }
    let current;
    try { current = readJsonc(text)?.[SETTING]; } catch { return { file, result: 'skipped' }; }
    if (!pointsToUs(current, dir)) return { file, result: 'none' };
    const next = withoutSetting(text, SETTING);
    if (next === null) return { file, result: 'skipped' };
    try { writeText(file, next); } catch { return { file, result: 'skipped' }; }
    return { file, result: 'removed' };
  });
}
