/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// Adds Samlify to Claude Code (Phase A, terminal first): the MCP server through Claude Code's own CLI
// (`claude mcp add-json --scope user`), and four hooks in the user's ~/.claude/settings.json: recall before each prompt
// (UserPromptSubmit), the note of the next session after a save and the reader's line (SessionStart), the history sync
// when a session ends (SessionEnd) and the check before an edit (PreToolUse, reader.mjs). Only when the person says yes: a shell alias so that `claude` opens through `samlify`. VS Code and Cursor run the same Claude
// Code (its extension reads the same user settings and MCP servers), so this one install covers them.
//
// One general verb per Claude Code setting (add a hook command under an event; remove ours again), so another tool
// that runs hooks or stdio MCP servers costs one small adapter. Never overwrites a file it cannot read: settings with
// comments or broken JSON are left as they are and the lines to add are printed instead.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeHome } from './history.mjs';
import { configDir } from './device.mjs';
import { STATUS_VERB, isOurs, readSaved, savedFile } from './statusline.mjs';

// UserPromptSubmit has room for recall (2.5 s) and, under the `samlify` command, a save (wrap.mjs, at most 4.5 s
// more); SessionStart gives the next session after a save its note.
// PreToolUse: the check before an edit in a session that used the reader (reader.mjs runGuard).
export const HOOKS = Object.freeze({ UserPromptSubmit: { verb: 'hook', timeout: 12 }, SessionStart: { verb: 'start', timeout: 5 }, SessionEnd: { verb: 'sync', timeout: 30 }, PreToolUse: { verb: 'guard', timeout: 5, matcher: 'Edit|Write|MultiEdit' } });
export const settingsFileOf = (env = process.env) => path.join(claudeHome(env), 'settings.json');

// The command a hook or the MCP entry runs: this node and this package's entry point, as absolute paths.
export const commandOf = (binPath, verb) => `"${process.execPath}" "${binPath}" ${verb}`;
// A hook of Samlify Connect, of any version or folder: what install replaces and uninstall removes.
const ours = (h) => typeof h?.command === 'string' && /samlify-connect\.mjs" (hook|sync|start|guard)$/.test(h.command);

function readSettings(file) {
  if (!fs.existsSync(file)) return { settings: {} };
  try {
    const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return { error: 'object' };
    return { settings };
  } catch { return { error: 'json' }; }
}
function writeSettings(file, settings) {
  if (fs.existsSync(file)) fs.copyFileSync(file, file + '.before-samlify');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.samlify-tmp';
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

// Ours under each event, and nothing else of ours: an older copy's hooks are replaced. { ok, file, added }.
export function addHooks({ binPath, file = settingsFileOf() }) {
  const { settings, error } = readSettings(file);
  // The line Claude Code shows while a hook runs: "Samlify" instead of its own wording (William, 3 Dec 2026, saw "prompt
  // search" in VS Code). Not in HOOKS, so the update contract stays the same.
  const entry = (h) => ({ type: 'command', command: commandOf(binPath, h.verb), timeout: h.timeout, statusMessage: 'Samlify' });
  const group = (h) => (h.matcher ? { matcher: h.matcher, hooks: [entry(h)] } : { hooks: [entry(h)] });
  if (error) return { ok: false, file, message: `${file} is not plain JSON, so it was left as it is. Add this under "hooks":\n${JSON.stringify(Object.fromEntries(Object.entries(HOOKS).map(([ev, h]) => [ev, [group(h)]])), null, 2)}` };
  const before = JSON.stringify(settings.hooks ?? null);
  const hooks = withoutOurs(settings.hooks);
  let added = 0;
  for (const [ev, h] of Object.entries(HOOKS)) {
    const had = JSON.parse(before ?? 'null')?.[ev]?.some?.((g) => g?.hooks?.some?.((x) => x?.command === entry(h).command));
    if (!had) added++;
    hooks[ev] = [...(Array.isArray(hooks[ev]) ? hooks[ev] : []), group(h)];
  }
  if (JSON.stringify(hooks) !== before) writeSettings(file, { ...settings, hooks });
  return { ok: true, file, added };
}

// Whether any hook of ours is in the settings (setup ran and uninstall did not).
export const hasHooks = (file = settingsFileOf()) => JSON.stringify(readSettings(file).settings?.hooks ?? null).includes('samlify-connect.mjs');

// The hooks with every one of ours taken out, and a group left empty by that taken out too.
function withoutOurs(all) {
  const hooks = {};
  if (!all || typeof all !== 'object' || Array.isArray(all)) return hooks;
  for (const [ev, groups] of Object.entries(all)) {
    if (!Array.isArray(groups)) { hooks[ev] = groups; continue; }
    const kept = groups.map((g) => (Array.isArray(g?.hooks) ? { ...g, hooks: g.hooks.filter((h) => !ours(h)) } : g)).filter((g) => !Array.isArray(g?.hooks) || g.hooks.length);
    if (kept.length) hooks[ev] = kept;
  }
  return hooks;
}

export function removeHooks({ file = settingsFileOf() } = {}) {
  const { settings, error } = readSettings(file);
  if (error) return { ok: false, file };
  const hooks = withoutOurs(settings.hooks);
  const removed = JSON.stringify(settings.hooks ?? {}).split('samlify-connect.mjs').length - JSON.stringify(hooks).split('samlify-connect.mjs').length;
  if (removed) writeSettings(file, { ...settings, hooks });
  return { ok: true, file, removed };
}

export function claudeCodeMcpArgs(binPath, name = 'samlify') {
  return ['mcp', 'add-json', '--scope', 'user', name, JSON.stringify({ type: 'stdio', command: process.execPath, args: [binPath, 'mcp'] })];
}
export const claudeCodeMcpRemoveArgs = (name = 'samlify') => ['mcp', 'remove', '--scope', 'user', name];

// ---------- the alias: `claude` opens through `samlify` (only when the person said yes) ----------

const ALIAS_START = '# samlify-connect: claude opens through samlify (samlify-connect uninstall takes this out)';
const ALIAS_END = '# samlify-connect end';
// One or more lines between the marks: 0.3.3 and older wrote only the claude line.
const BLOCK = new RegExp(`\\n?${ALIAS_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n(?:[^\\n]*\\n)*?${ALIAS_END}\\n?`, 'g');

// Every file an alias of ours may be in, and the one the person's shell reads (null: a shell this does not know).
export function rcFiles(env = process.env) {
  const home = env.HOME || os.homedir();
  const zsh = path.join(env.ZDOTDIR || home, '.zshrc');
  const all = [zsh, path.join(home, '.bashrc'), path.join(home, '.bash_profile')];
  const shell = path.basename(String(env.SHELL ?? ''));
  const mine = shell === 'zsh' ? zsh : shell === 'bash' ? path.join(home, process.platform === 'darwin' ? '.bash_profile' : '.bashrc') : null;
  return { all, mine };
}

// The alias line for this node and this copy of the `samlify` entry point. null when a path holds a quote.
export function aliasLine(samlifyBin) {
  if ([process.execPath, samlifyBin].some((p) => /['"\\$`]/.test(p))) return null;
  // samlify-connect too (2 Dec 2026: William typed `samlify-connect uninstall` as setup told him and got "command not
  // found", since npx leaves no command behind).
  const connectBin = path.join(path.dirname(samlifyBin), 'samlify-connect.mjs');
  if (/['"\\$`]/.test(connectBin)) return null;
  return `alias claude='"${process.execPath}" "${samlifyBin}"'\nalias samlify-connect='"${process.execPath}" "${connectBin}"'`;
}

export function addAlias({ file, samlifyBin }) {
  const line = aliasLine(samlifyBin);
  if (!line) return { ok: false };
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { if (err?.code !== 'ENOENT') return { ok: false }; }
  const without = text.replace(BLOCK, '\n');
  const next = (without && !without.endsWith('\n') ? without + '\n' : without) + `${ALIAS_START}\n${line}\n${ALIAS_END}\n`;
  if (next !== text) fs.writeFileSync(file, next);
  return { ok: true, file };
}

// Our block out of every file that has it, and nothing else of the file touched. { removed: number of files }.
export function removeAlias({ files }) {
  let removed = 0;
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    if (!text.includes(ALIAS_START)) continue;
    const next = text.replace(BLOCK, (m) => (m.startsWith('\n') && m.endsWith('\n') ? '\n' : ''));
    if (next !== text) { fs.writeFileSync(f, next); removed++; }
  }
  return { removed };
}

// ---------- the status line (statusline.mjs): ours in front, the person's own run behind it ----------

// Ours in Claude Code's statusLine, theirs kept aside exactly as it was (every field) for uninstall. A status line
// that is not a command, or settings that are not plain JSON, are left as they are. { ok, file, changed }.
export function addStatusLine({ binPath, file = settingsFileOf(), dir = configDir() }) {
  const { settings, error } = readSettings(file);
  if (error) return { ok: false, file, changed: false };
  const cur = settings.statusLine;
  const command = commandOf(binPath, STATUS_VERB);
  if (cur !== undefined && (!cur || typeof cur !== 'object' || Array.isArray(cur) || cur.type !== 'command' || typeof cur.command !== 'string')) return { ok: true, file, changed: false };
  if (cur && isOurs(cur.command)) {
    if (cur.command === command) return { ok: true, file, changed: false };
    writeSettings(file, { ...settings, statusLine: { ...cur, command } });
    return { ok: true, file, changed: true };
  }
  // Theirs is kept first: without that copy uninstall could not put it back, so nothing changes.
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${savedFile(dir)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ previous: cur ?? null }), { mode: 0o600 });
    fs.renameSync(tmp, savedFile(dir));
  } catch { return { ok: false, file, changed: false }; }
  writeSettings(file, { ...settings, statusLine: cur ? { ...cur, command } : { type: 'command', command } });
  return { ok: true, file, changed: true };
}

// Theirs back exactly when ours is still there; none when they had none. A status line they set since stays.
export function removeStatusLine({ file = settingsFileOf(), dir = configDir() } = {}) {
  const { settings, error } = readSettings(file);
  if (error) return { ok: false, file, changed: false };
  const cur = settings.statusLine;
  let changed = false;
  if (cur && typeof cur === 'object' && isOurs(cur.command)) {
    const previous = readSaved(dir);
    const next = { ...settings };
    if (previous) next.statusLine = previous; else delete next.statusLine;
    writeSettings(file, next);
    changed = true;
  }
  try { fs.rmSync(savedFile(dir), { force: true }); } catch { /* left behind, unused */ }
  return { ok: true, file, changed };
}
