/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The `samlify` command: runs the person's own `claude`, unchanged, in the same terminal, with every argument passed
// through. When a hook asks to save (pace.mjs) and every check holds, it ends that claude between turns
// (SIGTERM: Claude Code then ends its session hooks, gives the terminal back and exits, measured in 0.3 to 1.9 seconds)
// and starts `claude --resume` on a continued copy of the same conversation (continued.mjs) with the same arguments and
// the message the person just typed, or a new `claude` with the note when the copy cannot be made. Anything unsure,
// and it does not save: the session simply goes on as normal Claude Code. In a folder Claude Code would ask to trust
// again (the home folder) it never does. With the screen layer (screen.mjs) the swap is not seen.
//
// It never adds an argument of its own except the session to resume and the message passed on, and never a model,
// effort, mode or permission.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Screen } from './screen.mjs';
import { RUN_ENV, NOTE_ENV, WRAP_ENV, WAIT, inTime, writeRun, takeRequest, answer, noteSave } from './pace.mjs';
import { prepareSave, takeBack, under, HISTORY_ENV } from './session-link.mjs';

export { under, HISTORY_ENV };

// Claude Code's options (claude --help, 2.1.332) by what follows them. Anything else, and the run does not save.
const ONE = new Set(['--agent', '--agents', '--append-system-prompt', '--autocompact', '--debug-file', '--effort', '--fallback-model', '--json-schema', '--max-budget-usd', '--model', '-n', '--name', '--permission-mode', '--permission-prompts', '--plugin-dir', '--plugin-url', '--setting-sources', '--settings', '--system-prompt', '--system-prompt-snapshot', '--session-id', '--input-format', '--output-format', '--remote-control-session-name-prefix', '--environment']);
const MANY = new Set(['--add-dir', '--allowedTools', '--allowed-tools', '--disallowedTools', '--disallowed-tools', '--betas', '--file', '--mcp-config', '--tools']);
const MAYBE = new Set(['-d', '--debug', '-r', '--resume', '--prompt-suggestions']);
const FLAG = new Set(['--allow-dangerously-skip-permissions', '--ax-screen-reader', '--bare', '--brief', '--chrome', '--no-chrome', '-c', '--continue', '--dangerously-skip-permissions', '--disable-slash-commands', '--exclude-dynamic-system-prompt-sections', '--fork-session', '--ide', '--restricted', '--safe-mode', '--strict-mcp-config', '--verbose']);
// Not one interactive session in this terminal: passed straight through, never saved.
const ELSEWHERE = new Set(['-p', '--print', '-h', '--help', '-v', '--version', '--bg', '--background', '--cloud', '--desktop', '--teleport', '--from-pr', '--remote-control', '-w', '--worktree', '--tmux', '--no-session-persistence', '--include-hook-events', '--include-partial-messages', '--replay-user-messages', '--forward-subagent-text']);
// Which session to open: right for the first start, wrong for the next one.
const SESSION = new Set(['-c', '--continue', '-r', '--resume', '--session-id', '--fork-session']);

// { save, base }: whether this run may save, and the arguments the next session starts with (the person's own, minus
// the ones that pick a session and the first message).
export function planArgs(args) {
  const base = [];
  let prompt = false;
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '--') { if (i + 1 < args.length) prompt = true; break; }
    if (!a.startsWith('-') || a === '-') {
      // A first word that may be one of Claude Code's own commands (claude mcp, claude doctor): not a session here.
      if (!prompt && i === args.length - 1 && /^[a-z][a-z-]*$/.test(a)) return { save: false, base: [] };
      if (prompt) return { save: false, base: [] }; // two words outside quotes: not read the way claude reads them
      prompt = true;
      continue;
    }
    const [name, inline] = a.startsWith('--') && a.includes('=') ? [a.slice(0, a.indexOf('=')), true] : [a, false];
    if (ELSEWHERE.has(name)) return { save: false, base: [] };
    const keep = !SESSION.has(name);
    const take = (n) => { const part = args.slice(i, i + 1 + n); if (keep) base.push(...part); i += n; };
    if (FLAG.has(name)) { if (inline) return { save: false, base: [] }; take(0); continue; }
    if (ONE.has(name)) { if (inline) { take(0); continue; } if (i + 1 >= args.length) return { save: false, base: [] }; take(1); continue; }
    if (MAYBE.has(name)) { take(!inline && i + 1 < args.length && !String(args[i + 1]).startsWith('-') ? 1 : 0); continue; }
    if (MANY.has(name)) {
      let n = 0;
      if (!inline) while (i + 1 + n < args.length && !String(args[i + 1 + n]).startsWith('-')) n++;
      take(n);
      continue;
    }
    return { save: false, base: [] };
  }
  return { save: true, base };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Whether Claude Code remembers trusting `dir` (it or a folder above it, in its own config file). A new claude in a
// folder it does not remember asks "Do you trust this folder?" again: 2 Dec 2026, William's first save in his home
// folder, which Claude Code never remembers ("Yes lasts for this session only"). There a save is not worth that
// question, so it does not save. Only read, never written: trust is the person's to give.
export function trustedFolder(dir, env = process.env) {
  try {
    const file = env.CLAUDE_CONFIG_DIR ? path.join(env.CLAUDE_CONFIG_DIR, '.claude.json') : path.join(os.homedir(), '.claude.json');
    const projects = JSON.parse(fs.readFileSync(file, 'utf8'))?.projects;
    if (!projects || typeof projects !== 'object') return false;
    const home = path.resolve(os.homedir());
    for (let d = path.resolve(dir); ; d = path.dirname(d)) {
      if (d !== home && projects[d]?.hasTrustDialogAccepted === true) return true;
      if (path.dirname(d) === d) return false;
    }
  } catch { return false; }
}

// Runs claude until it ends for good; resolves with the exit code to leave with. With the screen layer (screen.mjs) a
// save does not wait for the ending claude.
export async function runWrapped({ bin, args, env = process.env, dir, ledger = noteSave, spawnImpl = spawn, screenOf = Screen.usable }) {
  const plan = dir ? planArgs(args) : { save: false, base: [] };
  if (plan.save && !trustedFolder(process.cwd(), env)) plan.save = false;
  let screen = null;
  if (plan.save) try { const python = screenOf({ env }); if (python) screen = new Screen({ python }); } catch { screen = null; }
  const passed = [];
  let launch = args, noteFile = null, n = 0, ending = null, child = null, ready = null;
  const forward = (sig) => () => { ending = sig; try { child?.kill(sig); } catch { /* gone */ } };
  // Ctrl+C belongs to claude (it reads it itself); between two sessions it must not end this command.
  const onInt = () => {};
  const onTerm = forward('SIGTERM'), onHup = forward('SIGHUP');
  process.on('SIGINT', onInt); process.on('SIGTERM', onTerm); process.on('SIGHUP', onHup);
  const envOf = (h) => {
    const e = { ...env };
    delete e[RUN_ENV]; delete e[NOTE_ENV];
    e[WRAP_ENV] = '1';
    if (plan.save) e[RUN_ENV] = dir;
    if (h) e[NOTE_ENV] = h;
    return e;
  };
  try {
    for (;;) {
      if (ready) { child = ready; ready = null; if (ending) child.kill(ending); } else {
        child = null;
        if (screen) {
          screen.begin();
          child = await screen.launch(bin, launch, envOf(noteFile));
          if (!child) { screen.end(); screen = null; } // no pseudo terminal: claude runs directly, as before
        }
        if (!child) child = spawnImpl(bin, launch, { stdio: 'inherit', env: envOf(noteFile) });
      }
      const exited = new Promise((resolve) => {
        child.once('exit', (code, signal) => resolve({ code, signal }));
        child.once('error', (err) => resolve({ code: err?.code === 'ENOENT' ? 127 : 1, signal: null, error: err }));
      });
      if (plan.save) try { writeRun(dir, { wrapper: process.pid, child: child.pid, passed }); } catch { plan.save = false; }
      let done = null;
      exited.then((r) => { done = r; });
      let next = null;
      while (!done && !next) {
        await sleep(WAIT.poll * 2);
        if (done || !plan.save || ending) continue;
        const req = takeRequest(dir);
        if (!req) continue;
        try { next = await trySave(req); } catch { answer(dir, req.id, false); plan.save = false; }
        // The next starts unseen before the ending one is cut (screen.mjs); a start too slow for the hook's wait, and
        // the save is undone with nothing ended.
        if (next && screen) next.fresh = await screen.launch(bin, next.args, envOf(next.noteFile), { hidden: true });
        if (next && !inTime(req)) { undo(next); next = null; }
      }
      if (next) {
        launch = next.args; noteFile = next.noteFile;
        const settle = () => Promise.race([exited, sleep(WAIT.exit)]).then(() => { try { answer(dir, next.id, true); } catch { /* the hook gives up */ } });
        next.commit();
        if (screen) {
          // The ending one is cut from the screen, then ends in its own terminal.
          const fresh = next.fresh;
          await screen.retire(child, next.started);
          child.kill('SIGTERM');
          settle();
          exited.then(next.clear);
          if (fresh) { ready = fresh; continue; }
          await exited;
          screen.end(); screen = null;
          continue;
        }
        child.kill('SIGTERM');
        await settle();
        // 2 Dec 2026, William's first real save: his own SessionEnd hooks held Claude Code past 3 seconds, the old code
        // said "no", claude then ended anyway and samlify left him at the shell with his message lost. Once SIGTERM
        // is sent the session is ending, so the save is owed: wait for the exit, however long, then start the next one.
        next.clear();
        await exited;
        continue;
      }
      if (done.error && done.code === 127) { screen?.end(); process.stderr.write('Claude Code was not found. Install it, then run samlify again.\n'); }
      return done.code ?? (128 + (signalNumber(done.signal) || 1));

      // A save taken back before claude was asked to end: the next claude, its record and its note go.
      function undo(r) {
        const files = takeBack(r, { dir, passed });
        if (r.fresh) { r.fresh.once('exit', files); screen?.abandon(r.fresh); } else files();
        answer(dir, r.id, false);
      }

      // Everything the next session needs, written before claude is asked to end (session-link.mjs).
      async function trySave(req) {
        const r = prepareSave({ req, dir, env, bin, childPid: child.pid, passed, seq: n + 1, ledger, argsOf: (continued, prompt) => (continued ? [...plan.base, '--resume', continued, '--', prompt] : [...plan.base, '--', prompt]) });
        if (r) n += 1;
        return r;
      }
    }
  } finally {
    process.off('SIGINT', onInt); process.off('SIGTERM', onTerm); process.off('SIGHUP', onHup);
    screen?.end();
    if (dir) try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* left for the daily clean-up */ }
  }
}

const signalNumber = (s) => ({ SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 })[s] ?? 0;
