#!/usr/bin/env node
/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// samlify-connect: Samlify inside Claude Code in the terminal (Phase A, 2 December 2026).
//   setup [<code>] [--engine <url>] connect this computer with the code from samlify.com/account/connect, add Samlify
//                                   (without a code: sign in in the browser it opens and confirm there, codeFromBrowser)
//                                   to Claude Code (MCP server and two hooks) and build the history library on this
//                                   computer once
//   saving                          this week's saving on this computer, from Claude Code's own token counts
//   sent [--all]                    every request this computer sent Samlify, from the log written at each send
//                                   (src/sent.mjs)
//   status                          whether this computer is connected, and whether this Claude Code passed Samlify's check
//                                   on the installed Claude Code (src/guard.mjs)
//   forget                          delete the history library on this computer and its key
//   uninstall                       take Samlify out of Claude Code again, and delete the library on this computer
//   mcp | hook | start | sync       what Claude Code runs: the MCP server, the recall hook, the note of the next
//                                   session after a save, the library update (src/library.mjs)
//   ping                            what start runs in the background: the active ping (src/usage.mjs) and the plan
//                                   check (src/usage.mjs noteAccess)
//   check-claude                    what `samlify` and the editor run in the background: the Claude Code update check
//   pause | resume                  Samlify off everywhere until resume: plain Claude Code (src/off.mjs)
//   reader on | off                 the read-only helper agent on a smaller model (src/reader.mjs); guard is its check
//                                   before an edit, run by Claude Code
//   saver on | off                  the plan saver, off until the person says yes (asked once, on Opus; src/implementer.mjs);
//                                   off leaves the person's folder byte for byte as before
//   exclude | include [<folder>]    Samlify off, or on again, for one project and the folders under it; exclusions lists
//                                   them. The library on this computer is built again without it.
//   status --json                   one JSON object for a program to read: numbers and states, no text of any chat
//   update-check | contract         the background update of the installed copy (src/update.mjs), and what a copy says
//                                   it is (version and contract) before an update applies it
//   menubar on | off                Samlify in the Mac menu bar: the plan's usage, this week's result, pause and resume
//                                   (asked once at setup on a Mac; src/menubar.mjs). Off takes the app and its login item out
//   status-line                     Claude Code's status line: keeps the plan's limit numbers, then runs the person's own
//                                   status line unchanged (src/statusline.mjs)
// `samlify` (bin/samlify.mjs) loads this file and runs claude itself, saving in long sessions (src/wrap.mjs), and
// `samlify-ext` (bin/samlify-ext.mjs) does the same for the Claude Code extension in VS Code and Cursor
// (src/stream.mjs): one file holds all of the client, so the shipped package is one bundle.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configDir, createDevice, loadDevice, saveDevice, signHeaders } from '../src/device.mjs';
import { assertSecureAddress, createEngine, DEFAULT_ENGINE } from '../src/engine.mjs';
import { serveStdio } from '../src/mcp.mjs';
import { buildTools, PublicError, PLAN_LINE, REMOVED_LINE, OFF_LINE } from '../src/tools.mjs';
import { runHook, runStart, markWelcome, isOffline } from '../src/hook.mjs';
import { RUN_ENV } from '../src/pace.mjs';
import { updateLibrary, searchLibrary, forgetLibrary } from '../src/library.mjs';
import { meterOf } from '../src/saving.mjs';
import { runCheck, guardLines, checkDue, claudeVersion, checkOf } from '../src/guard.mjs';
import { paused, setPaused, exclusions, excluded, setExcluded } from '../src/off.mjs';
import { readSaves } from '../src/pace.mjs';
import { addReader, removeReader, setReaderOff, readerOff, readerState, runGuard } from '../src/reader.mjs';
import { saverOnNow, saverOffNow, offerSaver, noteChoice, SAVER_ASK, SAVER_LINE, SAVER_ON, SAVER_OFF } from '../src/implementer.mjs';
import readline from 'node:readline';
import { addHooks, hasHooks, removeHooks, claudeCodeMcpArgs, claudeCodeMcpRemoveArgs, rcFiles, addAlias, removeAlias, addStatusLine, removeStatusLine } from '../src/install.mjs';
import { runWrapped } from '../src/wrap.mjs';
import { runStream } from '../src/stream.mjs';
import { runStatusLine, STATUS_VERB } from '../src/statusline.mjs';
import { writeLauncher, addEditors, removeEditors } from '../src/editors.mjs';
import { newRun } from '../src/pace.mjs';
import { NOTICE, USER_AGENT } from '../src/notice.mjs';
import { noteActivity, activeDue, sendActive, noteSetup, sendSetup, sendUsage, noteAccess, planOff, removedNow, planDue, PLAN_PATH } from '../src/usage.mjs';
import { notePaid, paidDue, claudePlan } from '../src/tier.mjs';
import { noteSent, readSent, sentLines } from '../src/sent.mjs';
import { offerMenubar, noteMenubar, menubarOn, menubarOff, menubarOut, MENUBAR_ASK, MENUBAR_LATER, MENUBAR_SOON, MENUBAR_NO, MENUBAR_OFF, MENUBAR_STUCK } from '../src/menubar.mjs';
import { newerCopy, kick, checkOnce, installedRoot, contractOf, statusLines, pointCurrent, baseOf } from '../src/update.mjs';

const BIN = fileURLToPath(import.meta.url);
const VERSION = JSON.parse(fs.readFileSync(path.join(path.dirname(BIN), '..', 'package.json'), 'utf8')).version;
const PAIR_PATH = '/account/api/connect/pair';
const SESSION_PATH = '/account/api/connect/session';
const SESSION_POLL = '/account/api/connect/session/poll';
const PAIR_ID = /^[A-Za-z0-9_-]{43}$/;
const CHECK = /^[A-HJ-NP-Z2-9]{4}$/;
const SESSION_MS = 15 * 60_000;
const CODE = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
const [cmd = 'mcp', ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
const CLAUDE = process.env.SAMLIFY_CLAUDE_BIN || 'claude';
function runQuiet(cmd, args) {
  return new Promise((resolve) => {
    let stderr = '';
    let child;
    try { child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] }); } catch { resolve({ status: 1, stderr: '' }); return; }
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', () => resolve({ status: 1, stderr }));
    child.on('close', (status) => resolve({ status, stderr }));
  });
}

// In a real terminal setup shows only a loading bar, then opens Claude Code (William, 2 Dec 2026: "just loading, and when
// it's at 100% it automatically opens a Claude window"). Errors still print in full, under the bar.
let quiet = false;
const say = (sv, en) => { if (!quiet) console.log(`${sv}\n${en}`); };
const sayErr = (sv, en) => { bar.stop(false); console.error(`${sv}\n${en}`); };
const bar = (() => {
  let shown = 0, to = 0, ceil = 0, timer = null, drawn = false, slow = 0, spin = 0;
  // A turning ring in the brand's three colours, so a slow step never looks stuck (William, 2 Dec 2026).
  const ARC = ['◜', '◠', '◝', '◞', '◡', '◟'];
  const HUE = ['248;217;91', '238;140;194', '133;84;231'];
  const draw = () => {
    const w = 28, n = Math.round((shown / 100) * w);
    const ring = shown >= 100 ? '\x1b[38;2;238;140;194m●' : `\x1b[38;2;${HUE[Math.floor(spin / 6) % 3]}m${ARC[spin % 6]}`;
    spin++;
    process.stdout.write(`\r  ${ring}\x1b[0m Samlify  \x1b[38;2;238;140;194m${'█'.repeat(n)}\x1b[38;2;60;62;70m${'░'.repeat(w - n)}\x1b[0m  ${String(shown).padStart(3)}%`);
    drawn = true;
  };
  const tick = () => {
    if (shown < to) shown++;
    else if (shown < ceil && ++slow % 6 === 0) shown++;
    draw();
  };
  return {
    // Moves quickly to `target`, then creeps toward `ceiling` while the step is still running, so it never looks stuck.
    to(target, ceiling = target) {
      if (!quiet) return;
      to = Math.max(to, target); ceil = Math.max(ceil, ceiling, to);
      if (!timer) { timer = setInterval(tick, 70); timer.unref(); }
    },
    async done() {
      if (!quiet) return;
      to = ceil = 100;
      while (shown < 100) { shown = Math.min(100, shown + 4); draw(); await new Promise((r) => setTimeout(r, 15)); }
      this.stop(true);
    },
    stop(clear) {
      if (timer) { clearInterval(timer); timer = null; }
      if (drawn) process.stdout.write(clear ? '\r\x1b[2K' : '\n');
      drawn = false;
    },
  };
})();

function engineOrNull(timeoutMs) {
  try { return createEngine({ device: loadDevice(), baseUrl: process.env.SAMLIFY_ENGINE_URL, timeoutMs, onAccess: (state) => noteAccess(state) }); } catch (err) { return { error: err }; }
}
async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

// Writes the request to the log of what is sent (src/sent.mjs). False, with one sentence, when it could not.
function logSent(url, body) {
  try { noteSent(url, body); return true; } catch {
    sayErr('Samlify Connect kunde inte skriva sin logg över vad den skickar, så inget skickades.', 'Samlify Connect could not write its log of what it sends, so nothing was sent.');
    return false;
  }
}

// Lines both pair paths and both library deletions share.
const DELETED = ['Biblioteket på den här datorn är raderat.', 'The library on this computer is deleted.'];
const gone = () => { sayErr('Samlify gick inte att nå. Kontrollera anslutningen.', 'Samlify could not be reached. Check your connection.'); process.exit(1); };
const refused = (status) => {
  if (status === 402) sayErr('Din Samlify-plan är inte aktiv: samlify.com/konto', 'Your Samlify plan is not active: samlify.com/konto');
  else if (status === 409) sayErr('Ta bort en dator på samlify.com/account/connect först.', 'Remove a computer at samlify.com/account/connect first.');
  else return;
  process.exit(1);
};

async function pair(code, url) {
  const device = loadDevice() || createDevice();
  const body = JSON.stringify({ code, deviceKey: device.deviceKey, name: os.hostname().replace(/\.local$/, '') });
  // Logged first, exactly as sent (src/sent.mjs); no log line, no request.
  if (!logSent(url + PAIR_PATH, body)) process.exit(1);
  let res;
  try {
    res = await fetch(url + PAIR_PATH, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT, ...signHeaders(device, PAIR_PATH, body) }, body, signal: AbortSignal.timeout(10000) });
  } catch { gone(); }
  refused(res.status);
  const data = res.ok ? await res.json().catch(() => null) : null;
  if (!data || typeof data.token !== 'string' || data.token.length < 32) {
    sayErr('Koden fungerade inte. Hämta en ny på samlify.com/account/connect.', 'The code did not work. Get a new one at samlify.com/account/connect.');
    process.exit(1);
  }
  saveDevice({ ...device, token: data.token, engine: url, pairedAt: Date.now() });
  noteAccess('ok'); // paired just now: an older note (a removed computer, an ended plan) no longer holds
}

// The person's browser at `link`: macOS `open`, Linux `xdg-open` (SAMLIFY_BROWSER replaces it, for the tests). Whether
// it opened; on any other system, or when the opener fails, the caller prints the link.
function openBrowser(link) {
  const cmd = process.env.SAMLIFY_BROWSER || (process.platform === 'darwin' ? 'open' : process.platform === 'linux' ? 'xdg-open' : '');
  if (!cmd) return Promise.resolve(false);
  return new Promise((resolve) => {
    let child;
    try { child = spawn(cmd, [link], { stdio: 'ignore', detached: true }); } catch { resolve(false); return; }
    // An opener that is still running after 3 seconds has passed the link on.
    const t = setTimeout(() => { child.unref(); resolve(true); }, 3000);
    child.once('error', () => { clearTimeout(t); resolve(false); });
    child.once('exit', (code) => { clearTimeout(t); resolve(code === 0); });
  });
}

// Setup without a code (3 December 2026): a pairing session from samlify.com, the browser opened at its link, and a
// question every 2 seconds until the person has signed in there (and has a plan) and pressed the button that shows the
// same 4 character check as this terminal. Then the server gives a normal one use code. The secret stays here.
async function codeFromBrowser(url) {
  const post = async (p, payload) => {
    const body = JSON.stringify(payload);
    if (!logSent(url + p, body)) process.exit(1);
    const r = await fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT }, body, signal: AbortSignal.timeout(10000) });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  let s;
  try { s = await post(SESSION_PATH, {}); } catch { gone(); }
  if (s.status === 429) { sayErr('För många försök. Vänta en minut och kör kommandot igen.', 'Too many tries. Wait a minute and run the command again.'); process.exit(1); }
  const d = s.data;
  if (s.status !== 200 || !d || !PAIR_ID.test(String(d.pair)) || !PAIR_ID.test(String(d.secret)) || !CHECK.test(String(d.check))) gone();
  // The Claude plan read here (tier.mjs claudePlan), the one word, so the page charges its price (William, 8 Dec 2026).
  const link = `${url}/account/connect/start?pair=${d.pair}&plan=${claudePlan()}`;
  const opened = await openBrowser(link);
  // Shown also under the loading bar: the check to compare, and the link when no browser opened.
  console.log(`Logga in i webbläsaren och koppla datorn. Kontrollkod: ${d.check}\nSign in in your browser and connect this computer. Check code: ${d.check}`);
  if (!opened) console.log(`Öppna länken: ${link}\nOpen this link: ${link}`);
  // The session's 15 minutes counted on this computer's own clock from now, never against the server's time (a clock
  // that is off would end the wait at once or never); the server's 404 ends it sooner.
  const until = Date.now() + SESSION_MS;
  bar.to(3, 16);
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 2000));
    let r;
    try { r = await post(SESSION_POLL, { pair: d.pair, secret: d.secret }); } catch { continue; }
    if (r.status === 200 && r.data?.state === 'ready') {
      const code = String(r.data.code ?? '').trim().toUpperCase();
      if (CODE.test(code)) return code;
      break;
    }
    if (r.status === 200 || r.status === 429 || r.status >= 500) continue;
    refused(r.status);
    break;
  }
  sayErr('Länken har gått ut. Kör kommandot igen.', 'The link has run out. Run the command again.');
  process.exit(1);
}

// npx runs this from npm's cache, which can be cleaned away: what Claude Code starts is a copy of this small package in
// the device's own folder, app/<version>, reached through the link `current` (src/update.mjs), so an update moves the
// link and never the hooks. Returns the entry point through the link.
function settle() {
  const from = path.resolve(path.dirname(BIN), '..');
  const dir = configDir();
  const to = path.join(dir, 'app', VERSION);
  if (path.resolve(from) !== path.resolve(to)) {
    const tmp = path.join(dir, 'app', `.setup-${process.pid}`);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
    for (const e of ['bin', 'src', 'package.json', 'README.md', 'LICENSE']) if (fs.existsSync(path.join(from, e))) fs.cpSync(path.join(from, e), path.join(tmp, e), { recursive: true });
    fs.rmSync(to, { recursive: true, force: true });
    fs.renameSync(tmp, to);
  }
  pointCurrent(dir, VERSION);
  return path.join(dir, 'current', 'bin', 'samlify-connect.mjs');
}

// At setup `claude` opens through `samlify` by default, with no question (William, 2 Dec 2026: one step, nothing to
// answer). --no-alias leaves it out; uninstall removes it. A person who once chose no keeps that choice.
// Returns whether `claude` opens through Samlify: then the editors do too (setupEditors).
async function offerAlias(samlifyBin) {
  const file = path.join(configDir(), 'alias.json');
  let yes = rest.includes('--no-alias') ? false : true;
  if (!rest.includes('--alias') && !rest.includes('--no-alias')) {
    try { if (JSON.parse(fs.readFileSync(file, 'utf8')).yes === false) yes = false; } catch { /* no earlier choice */ }
  }
  try { fs.mkdirSync(configDir(), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, JSON.stringify({ yes, at: Date.now() }), { mode: 0o600 }); } catch { /* asked again next time */ }
  if (!yes) return false;
  const { mine } = rcFiles();
  const r = mine ? addAlias({ file: mine, samlifyBin }) : { ok: false };
  if (!r.ok) sayErr('Aliaset kunde inte läggas till. Kör samlify i stället för claude.', 'The alias could not be added. Run samlify instead of claude.');
  return true;
}

// One question in the terminal: the answer, null when closed without one (Ctrl+D), false where no terminal can be asked.
async function askLine(q) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.CI) return false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on('SIGINT', () => { rl.close(); process.exit(130); });
  const a = await new Promise((done) => { rl.once('close', () => done(null)); rl.question(q, done); });
  rl.close();
  return a;
}

// The plan saver, asked once at setup and only on Opus (src/implementer.mjs offerSaver); Enter means yes, anything else
// no, and the answer is kept. Without a terminal nothing is asked: the saver stays off and one line says how to turn it on.
async function askSaver() {
  if (!offerSaver()) return;
  const out = (l) => process.stdout.write(`${l}\n`);
  const a = await askLine(`${SAVER_ASK[0]} [J/n]\n${SAVER_ASK[1]} [Y/n] `);
  if (a === false) { if (noteChoice(false)) out(SAVER_LINE); return; }
  // Closed without an answer (Ctrl+D): no, like any answer other than Enter or yes.
  const yes = a !== null && /^(j|ja|y|yes)?$/i.test(a.trim());
  if (yes && saverOnNow()) { noteChoice(true); out(SAVER_ON[0]); out(SAVER_ON[1]); return; }
  noteChoice(false);
  out(SAVER_OFF[0]); out(SAVER_OFF[1]);
}

// The menu bar, asked once at setup and only on a Mac once the app is out (src/menubar.mjs offerMenubar); yes must be
// said, anything else is no and is kept. Without a terminal nothing is asked and nothing is kept. The app says what it
// did; here only that it could not, printed also under setup's quiet loading bar, like the saver's answer.
async function askMenubar(cli) {
  if (!offerMenubar()) return;
  const a = await askLine(MENUBAR_ASK);
  if (a === false) return;
  if (!/^(j|ja|y|yes)$/i.test(String(a).trim())) { noteMenubar(false); console.log(MENUBAR_LATER); }
  else if (!(await menubarOn({ cli }))) console.log(MENUBAR_NO);
}

// VS Code and Cursor: the Claude Code extension starts claude through Samlify too (src/editors.mjs). Silent: an editor
// whose settings cannot be edited safely, or that has a wrapper of its own, is left as it is.
function setupEditors(binDir) {
  try {
    const launcher = writeLauncher({ entry: path.join(binDir, 'samlify-ext.mjs') });
    if (launcher) addEditors({ launcher });
  } catch { /* the terminal works as before; the editors stay plain Claude Code */ }
}

// One library writer at a time (sync.lock), or two would read the same turns and write the library over each other. A
// lock older than 10 minutes is stale. Waits up to `waitMs` for it; false when it did not get it.
async function withLock(fn, waitMs = 0) {
  const lock = path.join(configDir(), 'sync.lock');
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lock); break; } catch (err) {
      if (err?.code !== 'EEXIST' || i > 2 + waitMs / 500) return false;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 600_000) fs.rmSync(lock, { recursive: true, force: true }); else if (i * 500 < waitMs) await new Promise((r) => setTimeout(r, 500)); else return false; } catch { /* gone meanwhile */ }
    }
  }
  try { await fn(); return true; } finally { fs.rmSync(lock, { recursive: true, force: true }); }
}

async function main() {
  // First and lightest: Claude Code waits for the status line on every redraw.
  if (cmd === STATUS_VERB) {
    const chunks = [];
    try { for await (const c of process.stdin) chunks.push(c); } catch { /* nothing more to read */ }
    const input = Buffer.concat(chunks); // as bytes: their command gets exactly what Claude Code sent
    process.exitCode = await runStatusLine({ input });
    return;
  }
  if (['mcp', 'hook', 'sync'].includes(cmd)) kick({ bin: BIN });
  if (cmd === 'mcp') {
    // The library is searched on this computer; the engine is only asked whether the computer is connected. Not
    // connected: the tool still lists, and each call says how to connect.
    const ready = () => {
      const engine = engineOrNull(8000);
      if (engine.error) throw engine.error;
      if (planOff()) throw new PublicError(PLAN_LINE);
      if (removedNow()) throw new PublicError(REMOVED_LINE);
      if (paused() || excluded(process.cwd(), exclusions())) throw new PublicError(OFF_LINE);
    };
    serveStdio({ name: 'samlify', version: VERSION, tools: buildTools({ ready, search: (q) => searchLibrary(q) }) });
    return;
  }
  if (cmd === 'hook') {
    noteActivity('m');
    const input = await readStdin();
    const engine = engineOrNull(2500);
    if (!engine.error) await runHook({ input, engine, write: (s) => process.stdout.write(s) });
    return;
  }
  if (cmd === 'guard') {
    runGuard({ input: await readStdin(), write: (s) => process.stdout.write(s) });
    return;
  }
  if (cmd === 'start') {
    const input = await readStdin();
    runStart({ input, write: (s) => process.stdout.write(s) });
    noteActivity('s');
    // The active ping (src/usage.mjs), at most once an hour, and the plan check when its note is old (src/usage.mjs), in
    // the background: the session never waits for either.
    try {
      if ((activeDue() || planDue() || paidDue()) && loadDevice()?.token) spawn(process.execPath, [BIN, 'ping'], { detached: true, stdio: 'ignore' }).unref();
    } catch { /* the next start tries again */ }
    // Library work left over from a shutdown or sleep, or a saving number older than 6 hours: picked up in the background.
    try {
      const dir = configDir();
      let old = true;
      try { old = Date.now() - JSON.parse(fs.readFileSync(path.join(dir, 'meter.json'), 'utf8')).at > 6 * 3600_000; } catch { /* none yet */ }
      if ((old || fs.existsSync(path.join(dir, 'sync.pending'))) && !fs.existsSync(path.join(dir, 'sync.lock')) && loadDevice()?.token) {
        spawn(process.execPath, [BIN, 'sync', '--all'], { detached: true, stdio: 'ignore' }).unref();
      }
    } catch { /* the next start tries again */ }
    return;
  }
  if (cmd === 'ping') {
    const engine = engineOrNull(8000);
    if (engine.error) return;
    await sendActive({ engine, client: VERSION }).catch(() => {});
    // An empty body: the answer itself (402 or 200) is the plan, noted by the engine; a 200 may name the paid tier
    // (src/tier.mjs notePaid).
    if (planDue() || paidDue()) await engine.post(PLAN_PATH, {}).then(notePaid, () => {});
    return;
  }
  if (cmd === 'sync') {
    // SessionEnd sends what it knows on stdin; nothing of it is needed.
    if (!process.stdin.isTTY) await readStdin().catch(() => '');
    // A session ended by a save: its sync waits for the next session end, so the next one starts at once.
    if (process.env[RUN_ENV] && fs.existsSync(path.join(process.env[RUN_ENV], 'saving'))) return;
    // As Claude Code's SessionEnd hook, which holds the exit for it: a short timeout for the reports, and none at all
    // while Samlify could not be reached twice in a row a moment ago (src/hook.mjs); they go with a later sync.
    const all = rest.includes('--all');
    const engine = engineOrNull(all ? 15000 : 3000);
    if (engine.error) return;
    const offline = !all && isOffline(configDir());
    const pending = path.join(configDir(), 'sync.pending');
    await withLock(async () => {
      // The library on this computer takes in what is new (src/library.mjs). Nothing of it is sent. A keychain that did
      // not answer leaves it for the next session start.
      let r = null;
      try { r = updateLibrary(); } catch { r = null; }
      try { if (r && !r.skipped) fs.rmSync(pending, { force: true }); else fs.writeFileSync(pending, String(Date.now()), { mode: 0o600 }); } catch { /* tried again at the next start */ }
      // The saving number for the line at session start, worked out here so no session waits for it.
      let week = null;
      if (all) {
        try {
          const m = meterOf();
          week = m;
          fs.writeFileSync(path.join(configDir(), 'meter.json'), JSON.stringify({ times: Number.isFinite(m.times) ? m.times : 0, measured: m.measured ?? 0, used: m.used ?? 0, without: m.would ?? 0, at: Date.now() }), { mode: 0o600 });
        } catch {
          // Counted as nothing for 6 hours, so starts do not keep spawning a count that fails.
          try { fs.writeFileSync(path.join(configDir(), 'meter.json'), JSON.stringify({ times: 0, measured: 0, at: Date.now() }), { mode: 0o600 }); } catch { /* next start */ }
        }
      }
      // The setup event when one waits, and the saving numbers at most every 6 hours (src/usage.mjs). Never throws.
      if (!offline) await sendUsage({ engine, client: VERSION, week });
    });
    return;
  }
  if (cmd === 'setup') {
    // No code (the line on samlify.com since 3 Dec 2026): the browser gives one (codeFromBrowser).
    const given = rest[0] === undefined || rest[0].startsWith('--') ? null : rest[0];
    let code = String(given ?? '').trim().toUpperCase();
    const url = String(flag('--engine') || process.env.SAMLIFY_ENGINE_URL || DEFAULT_ENGINE).replace(/\/+$/, '');
    if (given !== null && !CODE.test(code)) { sayErr('Använd: samlify-connect setup <kod från samlify.com/account/connect>', 'Use: samlify-connect setup <code from samlify.com/account/connect>'); process.exit(2); }
    try { if (!/^https?:\/\//.test(url)) throw new PublicError('The address must start with https://'); assertSecureAddress(url); } catch (err) { console.error(err.publicMessage ?? err.message); process.exit(2); }
    // An older copy (npx's cache) hands setup to the newest signed one; that one does not look again.
    if (!process.env.SAMLIFY_SETUP_FRESH) {
      const fresh = await newerCopy({ version: VERSION, tmpRoot: os.tmpdir() });
      if (fresh) {
        const run = spawnSync(process.execPath, [fresh.entry, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, SAMLIFY_SETUP_FRESH: '1' } });
        fs.rmSync(fresh.root, { recursive: true, force: true });
        process.exit(run.status ?? 1);
      }
    }
    const live = process.stdin.isTTY && process.stdout.isTTY && !rest.includes('--no-start') && !rest.includes('--no-claude') && !process.env.CI;
    quiet = Boolean(live);
    if (given === null) code = await codeFromBrowser(url);
    bar.to(18, 30);
    await pair(code, url);
    bar.to(32, 50);
    let wrapper = null;
    if (!rest.includes('--no-claude')) {
      const bin = settle();
      wrapper = path.join(path.dirname(bin), 'samlify.mjs');
      // An older copy's MCP server is taken out first, or `add-json` keeps it ("already exists") while the hooks move on.
      // Not spawnSync: the loading bar keeps moving while Claude Code's CLI works.
      await runQuiet(process.env.SAMLIFY_CLAUDE_BIN || 'claude', claudeCodeMcpRemoveArgs());
      bar.to(40, 50);
      const r = await runQuiet(process.env.SAMLIFY_CLAUDE_BIN || 'claude', claudeCodeMcpArgs(bin));
      if (r.status !== 0 && !/already exists/i.test(r.stderr ?? '')) {
        sayErr('Datorn är kopplad, men Claude Code hittades inte. Installera Claude Code och kör kommandot igen.', 'This computer is connected, but Claude Code was not found. Install Claude Code and run the command again.');
        process.exit(1);
      }
      bar.to(52, 56);
      const h = addHooks({ binPath: bin });
      if (!h.ok) { bar.stop(false); console.error(h.message); process.exit(1); }
      if (!readerOff()) addReader(); // a file of the same name of the person's own stays as it is
      if (await offerAlias(path.join(path.dirname(bin), 'samlify.mjs'))) setupEditors(path.dirname(bin));
      try { addStatusLine({ binPath: bin }); } catch { /* no limit numbers from the terminal; nothing else changes */ }
    }
    // In a terminal the library is built in the background, so Claude Code opens in seconds (2 Dec 2026: William's first
    // run sat at 82 % for minutes while 800 parts were read and sent). What is new follows at each session end anyway.
    // Sent by the next history sync (src/usage.mjs), so setup never waits for it.
    noteSetup();
    if (live && wrapper) {
      try { spawn(process.execPath, [path.join(path.dirname(wrapper), 'samlify-connect.mjs'), 'sync', '--all'], { detached: true, stdio: 'ignore' }).unref(); } catch { /* the first session end sends it */ }
      await bar.done();
      await askSaver();
      await askMenubar(path.join(path.dirname(wrapper), 'samlify-connect.mjs'));
      markWelcome();
      const run = spawnSync(process.execPath, [wrapper], { stdio: 'inherit' });
      process.exit(run.status ?? 0);
    }
    bar.to(60, 97); // only without a terminal: the bar is off there
    try { updateLibrary(); } catch { /* the first session end builds it */ }
    // Without a terminal no background sync follows: the setup event goes here, on a short timeout, never the saving.
    try { await sendSetup({ engine: createEngine({ device: loadDevice(), timeoutMs: 2500 }), client: VERSION }); } catch { /* silent */ }
    say('Klart: Samlify finns i Claude Code. Dina chattar stannar på den här datorn.',
      'Done: Samlify is in Claude Code. Your chats stay on this computer.');
    // In a real terminal setup went straight into Claude Code above (William, 2 Dec 2026); here it says what to do.
    if (wrapper) {
      await askSaver();
      await askMenubar(path.join(path.dirname(wrapper), 'samlify-connect.mjs'));
      say('Öppna ett nytt terminalfönster och skriv claude som vanligt. Ångra: samlify-connect uninstall.', 'Open a new terminal window and type claude as usual. Undo: samlify-connect uninstall.');
    }
    return;
  }
  if (cmd === 'saving') {
    // 2 Dec 2026: savingOf compares tokens per message in different sessions doing different work, with cache reads at
    // full price; on a test Mac it said "247,913,550 tokens saved, about 11 %" while no save had happened. Only the
    // saving counted per save is shown until a same-task measurement backs the other.
    for (const line of [...meterOf().lines, ...guardLines({ bin: CLAUDE })]) console.log(line);
    return;
  }
  if (cmd === 'sent') {
    for (const line of sentLines(readSent(), { all: rest.includes('--all') })) console.log(line);
    return;
  }
  if (cmd === 'status' && rest.includes('--json')) {
    // For a program (the menu bar): states and numbers only. The saving numbers are the last sync's (meter.json).
    let m = null, last = null;
    try { m = JSON.parse(fs.readFileSync(path.join(configDir(), 'meter.json'), 'utf8')); } catch { /* no sync yet */ }
    const n = (v) => (Number.isFinite(v) ? v : null);
    try { last = Math.max(...readSaves(configDir(), 0).map((r) => r.at).filter(Number.isFinite)); } catch { /* none */ }
    const v = claudeVersion(CLAUDE), ex = exclusions();
    console.log(JSON.stringify({
      version: VERSION, connected: !!loadDevice()?.token, paused: paused(),
      claude: { version: v, check: v ? checkOf(v) : null }, exclusions: ex.broken ? null : ex.paths.length,
      saving: m && { used: n(m.used), without: n(m.without), times: n(m.times), measured: n(m.measured), at: n(m.at) },
      lastSave: Number.isFinite(last) ? new Date(last).toISOString() : null, reader: readerOff() ? 'off' : readerState(),
    }));
    return;
  }
  if (cmd === 'status') {
    console.log(NOTICE);
    const d = loadDevice();
    if (d?.token) say(`Kopplad till ${d.engine}.`, `Connected to ${d.engine}.`);
    else say('Inte kopplad: samlify.com/account/connect', 'Not connected: samlify.com/account/connect');
    for (const line of [...statusLines({ version: VERSION, bin: BIN }), ...guardLines({ bin: CLAUDE })]) console.log(line);
    if (paused()) say('Pausad: Claude Code körs utan Samlify tills samlify-connect resume.', 'Paused: Claude Code runs without Samlify until samlify-connect resume.');
    const ex = exclusions();
    if (ex.broken || ex.paths.length) say(`Av i ${ex.broken ? 'alla' : ex.paths.length} projekt: samlify-connect exclusions`, `Off in ${ex.broken ? 'all' : ex.paths.length} project(s): samlify-connect exclusions`);
    return;
  }
  if (cmd === 'pause' || cmd === 'resume') {
    setPaused(cmd === 'pause');
    // The reader goes with it: out while paused, back on resume when it is on and setup ran.
    if (cmd === 'pause') removeReader(); else if (!readerOff() && hasHooks()) addReader();
    if (cmd === 'pause') say('Pausad: Claude Code körs utan Samlify. Slå på igen: samlify-connect resume', 'Paused: Claude Code runs without Samlify. On again: samlify-connect resume');
    else say('Samlify är på igen.', 'Samlify is on again.');
    return;
  }
  if (cmd === 'reader' && (rest[0] === 'on' || rest[0] === 'off')) {
    const off = rest[0] === 'off';
    let ok = false;
    // On: added now when Samlify is in Claude Code (setup ran), else at the next setup.
    try { ok = setReaderOff(off) && (off || !hasHooks() || paused() || addReader().ok); } catch { ok = false; }
    if (ok) say(`Läsaren: ${off ? 'av' : 'på'}.`, `The reader: ${rest[0]}.`);
    else { sayErr('Det gick inte (en egen agent samlify-reader lämnas som den är).', 'That did not work (an agent samlify-reader of your own is left as it is).'); process.exitCode = 1; }
    return;
  }
  if (cmd === 'saver' && (rest[0] === 'on' || rest[0] === 'off')) {
    const off = rest[0] === 'off';
    if (off ? saverOffNow() : saverOnNow()) say(...(off ? SAVER_OFF : SAVER_ON));
    else { sayErr('Det gick inte (en egen agent samlify-implementer lämnas som den är).', 'That did not work (an agent samlify-implementer of your own is left as it is).'); process.exitCode = 1; }
    return;
  }
  if (cmd === 'menubar' && rest[0] === 'off') {
    const gone = menubarOff();
    noteMenubar(false);
    if (gone) say(...MENUBAR_OFF); else { console.error(MENUBAR_STUCK); process.exitCode = 1; }
    return;
  }
  if (cmd === 'menubar' && rest[0] === 'on') {
    // The settled copy when setup made one (what the hooks run), else this one.
    const settled = path.join(configDir(), 'current', 'bin', 'samlify-connect.mjs');
    const no = !menubarOut() ? MENUBAR_SOON : !(await menubarOn({ cli: fs.existsSync(settled) ? settled : BIN })) && MENUBAR_NO;
    if (no) { console.error(no); process.exitCode = 1; }
    return;
  }
  if (cmd === 'exclusions') {
    const ex = exclusions();
    if (ex.broken) { sayErr('Listan gick inte att läsa, så Samlify är av överallt tills den är lagad.', 'The list could not be read, so Samlify is off everywhere until it is fixed.'); process.exitCode = 1; return; }
    if (!ex.paths.length) say('Inget projekt är undantaget.', 'No project is excluded.');
    for (const p of ex.paths) console.log(p);
    return;
  }
  if (cmd === 'exclude' || cmd === 'include') {
    const on = cmd === 'exclude', folder = path.resolve(rest[0] ?? '.');
    try { setExcluded(folder, on); } catch {
      sayErr('Listan gick inte att ändra. Försök igen.', 'The list could not be changed. Try again.');
      process.exit(1);
    }
    // The library is built again under the new list now, under the sync's lock (a sync running meanwhile does not
    // write; library.mjs). Until it is, the old library is not searched at all.
    let built = false;
    await withLock(() => { try { built = !updateLibrary().skipped; } catch { /* built = false */ } }, 30_000);
    if (!built) try { fs.writeFileSync(path.join(configDir(), 'sync.pending'), String(Date.now()), { mode: 0o600 }); } catch { /* the next sync builds it */ }
    if (on) say(`Samlify är av i ${folder}.${built ? ' Dess chattar är borta ur biblioteket på den här datorn.' : ''}`, `Samlify is off in ${folder}.${built ? ' Its chats are out of the library on this computer.' : ''}`);
    else say(`Samlify är på i ${folder} igen.`, `Samlify is on in ${folder} again.`);
    return;
  }
  if (cmd === 'forget') {
    if (forgetLibrary()) say(...DELETED);
    else { sayErr('Biblioteket gick inte att radera. Försök igen.', 'The library could not be deleted. Try again.'); process.exitCode = 1; }
    return;
  }
  if (cmd === 'redeem') {
    // An AppSumo code (hosted src/connect-lifetime.js), also after a plan ended; Samlify words the answer. Not connected:
    // engineOrNull's own error, which names the page where a code is redeemed instead. Refusals end as main's errors do.
    const e = engineOrNull(8000), r = await (e.post?.('/account/api/connect/redeem', { code: rest[0] }) ?? Promise.reject(e.error));
    if (!r?.ok) throw new PublicError(r?.line);
    notePaid(r);
    return console.log(r.line);
  }
  if (cmd === 'contract') return console.log(`${VERSION} ${contractOf()}`);
  if (cmd === 'update-check') {
    const base = baseOf();
    if (base) await checkOnce({ root: installedRoot(BIN), version: VERSION, base });
    return;
  }
  if (cmd === 'check-claude') {
    console.log(JSON.stringify(await runCheck({ bin: CLAUDE })));
    return;
  }
  if (cmd === 'uninstall') {
    spawnSync(process.env.SAMLIFY_CLAUDE_BIN || 'claude', claudeCodeMcpRemoveArgs(), { stdio: 'ignore' });
    const h = removeHooks();
    removeAlias({ files: rcFiles().all });
    try { removeEditors(); } catch { /* left for the next uninstall */ }
    try { removeStatusLine(); } catch { /* left for the next uninstall */ }
    removeReader();
    saverOffNow();
    if (!menubarOff()) console.error(MENUBAR_STUCK);
    say('Samlify är borttaget ur Claude Code.', 'Samlify is removed from Claude Code.');
    if (forgetLibrary()) say(...DELETED);
    else sayErr('Biblioteket gick inte att radera: kör samlify-connect forget.', 'The library could not be deleted: run samlify-connect forget.');
    if (!h.ok) console.error(`${h.file}: not plain JSON, remove the samlify-connect hooks by hand.`);
    return;
  }
  if (cmd === '--version') return console.log(VERSION);
  console.error('Commands: setup, saving, sent, status, redeem, pause, resume, exclude, include, exclusions, reader on|off, saver on|off, menubar on|off, forget, uninstall');
  process.exit(2);
}

// The Claude Code check (src/guard.mjs) of `bin`, in the background and only when due: claude never waits for it.
function checkInBackground(bin) {
  try {
    if (!checkDue({ bin })) return;
    const check = spawn(process.execPath, [BIN, 'check-claude'], { detached: true, stdio: 'ignore', env: { ...process.env, SAMLIFY_CLAUDE_BIN: bin } });
    check.on('error', () => {});
    check.unref();
  } catch { /* no check this start: saves on an unchecked version use the note */ }
}

// `samlify`: your own claude in this terminal, every argument passed through; without a connected computer plain claude.
async function wrapMain() {
  const args = process.argv.slice(2);
  // Do not set process.title: on macOS it made the terminal title show the environment after "samlify" (seen 2 Dec
  // 2026, "samlify TMPDIR=..."), and the environment can hold keys.
  // The Claude Code check (src/guard.mjs) and the update check run on their own in the background: claude starts at once.
  checkInBackground(CLAUDE);
  kick({ bin: BIN });
  let dir = null;
  try { dir = newRun(); } catch { dir = null; } // no folder for this run: plain claude, no save
  let code;
  try {
    code = await runWrapped({ bin: CLAUDE, args, dir });
  } catch {
    code = spawnSync(CLAUDE, args, { stdio: 'inherit' }).status ?? 1;
  }
  process.exit(code);
}

// `samlify-ext <the editor's claude> <arguments>`: the Claude Code extension's claude, through Samlify (src/stream.mjs).
// Before anything is read from the editor, any failure runs that claude directly; nothing is ever printed to stdout.
async function extMain() {
  const [bin, ...args] = process.argv.slice(2);
  if (!bin) process.exit(127);
  let dir = null;
  checkInBackground(bin);
  try { kick({ bin: BIN }); } catch { /* no update check this start */ }
  try { dir = newRun(); } catch { dir = null; } // no folder for this run: no save
  let done;
  try {
    done = await runStream({ bin, args, dir });
  } catch {
    done = { code: spawnSync(bin, args, { stdio: 'inherit' }).status ?? 1, signal: null };
  } finally {
    if (dir) try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* left for the daily clean-up */ }
  }
  // Everything claude wrote reaches the editor before this ends, then the same ending as claude's.
  await new Promise((resolve) => { try { process.stdout.write('', resolve); } catch { resolve(); } });
  if (done?.signal) { try { process.kill(process.pid, done.signal); } catch { /* fall through */ } }
  if (done?.error && done.code === 127) process.stderr.write('Claude Code was not found.\n');
  process.exit(done?.code ?? 1);
}

(globalThis.samlifyExt ? extMain() : globalThis.samlifyWrap ? wrapMain() : main()).catch((err) => {
  console.error(err instanceof PublicError ? err.message : 'Something went wrong.');
  process.exit(1);
});

