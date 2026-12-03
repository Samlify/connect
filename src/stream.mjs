/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The editor front part: what the Claude Code extension in VS Code and Cursor starts when its setting
// claudeCode.claudeProcessWrapper points to Samlify. The extension then runs `<wrapper> <its claude> <arguments>` and
// talks to that claude in JSON lines over stdin and stdout (--input-format and --output-format stream-json; read from
// extension 2.1.334 on 2 Dec 2026). This runs the same claude with the same arguments and passes every byte through,
// both ways, unchanged. It is not between Claude Code and Anthropic: only between the editor and its own claude.
//
// The saving is the shared engine's (session-link.mjs): when a hook asks to save and every check holds, between turns,
// the next claude is started and made ready unseen, the old one is ended, and the message the person just sent goes to
// the next one. What the next one needs from the editor's own setup is sent to it again first (the control requests
// that set the session up: initialize, permission mode, model, thinking, MCP servers), and their answers are kept from
// the editor, which already has them. The editor learns the next session's id from that session's own init message,
// as it does after any new session (its sessionIdArrived), and what it sends with the old id is sent on with the new.
//
// Anything not known, and it does not save: the run is then plain Claude Code with a pipe in between. It never adds a
// model, effort, mode or permission flag, and never answers anything for the person.

import { spawn } from 'node:child_process';
import { RUN_ENV, NOTE_ENV, WRAP_ENV, WAIT, writeRun, takeRequest, answer, noteSave, inTime, stopSaving } from './pace.mjs';
import { configDir } from './device.mjs';
import { prepareSave, takeBack } from './session-link.mjs';
import { limitsFromEvent, noteLimits } from './limits.mjs';

// Claude Code's options as the extension's SDK writes them (extension 2.1.334, 2 Dec 2026), by what follows them.
const VALUE = new Set(['--output-format', '--input-format', '--thinking', '--max-thinking-tokens', '--thinking-display', '--effort', '--model', '--agent', '--betas', '--json-schema', '--debug-file', '--permission-prompt-tool', '--permission-prompts', '--channels', '--allowedTools', '--allowed-tools', '--disallowedTools', '--disallowed-tools', '--tools', '--mcp-config', '--setting-sources', '--permission-mode', '--fallback-model', '--project-config-root', '--add-dir', '--plugin-dir', '--initialize-fields', '--managed-settings', '--settings', '--append-system-prompt', '--system-prompt']);
// Not --replay-user-messages: claude would echo the message passed on a second time.
const FLAG = new Set(['--verbose', '--debug', '--strict-mcp-config', '--allow-dangerously-skip-permissions', '--dangerously-skip-permissions', '--include-hook-events', '--include-partial-messages', '--session-mirror', '--managed-settings-in-initialize']);
// Which session to open: right for the first start, wrong for the next one.
const SESSION_VALUE = new Set(['--resume', '--session-id', '--resume-session-at', '--resume-drops-turn']);
const SESSION_FLAG = new Set(['--continue', '--fork-session']);

// { stream, save, base }: whether this is the extension's JSON conversation, whether it may save, and the arguments
// the next claude starts with (the extension's own, minus the ones that pick a session). Anything else: no.
export function planStream(args) {
  const base = [];
  let save = true, input = null, output = null;
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (!a.startsWith('--')) { save = false; continue; }
    const eq = a.indexOf('=');
    const name = eq > 0 ? a.slice(0, eq) : a;
    let value = eq > 0 ? a.slice(eq + 1) : null;
    const takesValue = VALUE.has(name) || SESSION_VALUE.has(name);
    let part = [a];
    if (takesValue && value === null) {
      if (i + 1 >= args.length) { save = false; continue; }
      value = String(args[i + 1]);
      part = [a, value];
      i += 1;
    }
    if (name === '--input-format') input = value;
    if (name === '--output-format') output = value;
    if (SESSION_VALUE.has(name) || SESSION_FLAG.has(name)) { if (SESSION_FLAG.has(name) && value !== null) save = false; continue; }
    if (VALUE.has(name)) { base.push(...part); continue; }
    if (FLAG.has(name) && value === null) { base.push(...part); continue; }
    save = false; // not known: --no-session-persistence, --max-turns, --max-budget-usd, --task-budget, --sdk-url, ...
  }
  const stream = input === 'stream-json' && output === 'stream-json';
  return { stream, save: stream && save, base: stream && save ? base : [] };
}

// Control requests from the editor that set the session up: sent to the next claude again, in the same order.
const REPLAY = new Set(['initialize', 'set_permission_mode', 'set_model', 'set_max_thinking_tokens', 'mcp_set_servers', 'mcp_toggle', 'apply_flag_settings', 'set_prompt_suggestions_paused', 'set_chrome_browser_hints']);
// Control requests that only ask: they leave nothing behind for a next claude.
const ASKS = new Set(['interrupt', 'get_context_usage', 'get_usage', 'get_status', 'get_settings', 'get_plan', 'get_hooks_listing', 'get_memory_dialog', 'get_skills_dialog', 'get_sandbox_dialog', 'get_chrome_dialog', 'get_chrome_browsers', 'get_task_output', 'mcp_status', 'list_permission_rules', 'read_file', 'export_conversation', 'background_tasks', 'message_rated', 'prompt_draft_activity', 'generate_session_title']);
// Editor lines that are not part of the conversation and ask for nothing.
const QUIET_TYPES = new Set(['keep_alive']);

const NL = 10;
// Splits a byte stream into whole lines (each with its newline), so a line is never cut in two between reads.
export class Lines {
  constructor() { this.parts = []; }
  push(chunk) {
    const out = [];
    let from = 0;
    for (let at = chunk.indexOf(NL); at >= 0; at = chunk.indexOf(NL, from)) {
      const piece = chunk.subarray(from, at + 1);
      out.push(this.parts.length ? Buffer.concat([...this.parts, piece]) : piece);
      this.parts = [];
      from = at + 1;
    }
    if (from < chunk.length) this.parts.push(chunk.subarray(from));
    return out;
  }
  rest() { const r = this.parts.length ? Buffer.concat(this.parts) : null; this.parts = []; return r; }
}

const parse = (buf) => { try { const d = JSON.parse(buf.toString('utf8')); return d && typeof d === 'object' && !Array.isArray(d) ? d : null; } catch { return null; } };
const lineOf = (d) => Buffer.from(JSON.stringify(d) + '\n', 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];

// The text of a user message as a hook sees it: a string, or its text blocks.
function textsOf(d) {
  const c = d?.message?.content;
  if (typeof c === 'string') return [c];
  if (!Array.isArray(c)) return [];
  const texts = c.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text);
  return [...texts, texts.join('\n'), texts.join('\n\n')];
}

// Runs the extension's claude until it ends for good. Resolves with { code, signal } to leave with.
export async function runStream({ bin, args, env = process.env, dir = null, spawnImpl = spawn, input = process.stdin, output = process.stdout, errOut = process.stderr, ledger = noteSave, limits = (found) => noteLimits(found, { dir: configDir(env) }) }) {
  const plan = planStream(args);
  if (!dir) plan.save = false;
  // Not the JSON conversation (a version or account check, a command): claude on the editor's own pipes, untouched.
  if (!plan.stream) {
    const child = spawnImpl(bin, args, { stdio: 'inherit', env });
    const forward = (sig) => () => { try { child.kill(sig); } catch { /* gone */ } };
    const handlers = SIGNALS.map((s) => [s, forward(s)]);
    for (const [s, h] of handlers) process.on(s, h);
    try {
      return await new Promise((resolve) => {
        child.once('exit', (code, signal) => resolve({ code, signal }));
        child.once('error', (err) => resolve({ code: err?.code === 'ENOENT' ? 127 : 1, signal: null, error: err }));
      });
    } finally { for (const [s, h] of handlers) process.off(s, h); }
  }
  const passed = [];
  let n = 0, ended = false, inputEnded = false;
  // The conversation as seen in the pipe.
  let open = 0;              // user messages sent whose turn has not ended (a result)
  let candidate = null;      // the user message that started the turn now running, when it came between turns
  let stopped = false;       // this run no longer saves (stop(): the hooks stop asking too)
  const pendingFromEditor = new Set(), pendingFromClaude = new Set();
  const setup = [];          // the editor's set-up control requests, in order (lines)
  let mode = null;           // the permission mode claude last said it is in
  let seenId = null;         // the session id claude last said in its init (what the editor knows)
  let oldId = null, newId = null; // after a save: the id the editor may still send, and the one that replaced it
  let swap = null;           // a save being made ready: { queue: [lines], next }
  const dropped = new Set();  // questions of a next claude that was taken back: the editor's answers go nowhere
  const stop = () => { if (!stopped && dir) stopSaving(dir); stopped = true; };

  const envOf = (h) => {
    const e = { ...env };
    delete e[RUN_ENV]; delete e[NOTE_ENV];
    e[WRAP_ENV] = '1';
    if (plan.save) e[RUN_ENV] = dir;
    if (h) e[NOTE_ENV] = h;
    return e;
  };

  // ---------- one claude: its pipes, with its output passed on unless it is held back or retired ----------
  const start = (argv, h) => {
    const child = spawnImpl(bin, argv, { stdio: ['pipe', 'pipe', 'pipe'], env: envOf(h) });
    const c = { child, lines: new Lines(), held: null, retired: false, waiters: new Map(), asks: new Set(), refused: false, exited: null };
    c.exited = new Promise((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
      child.once('error', (err) => resolve({ code: err?.code === 'ENOENT' ? 127 : 1, signal: null, error: err }));
    });
    child.stdin.on('error', () => { /* it ended: what follows goes nowhere */ });
    child.stdout.on('data', (chunk) => {
      if (c.retired) return;
      for (const line of c.lines.push(chunk)) fromClaude(c, line);
    });
    child.stderr.on('data', (chunk) => { if (!c.retired && !c.held) errOut.write(chunk); });
    return c;
  };
  const send = (c, line) => { try { if (!c.child.stdin.write(line)) { input.pause(); c.child.stdin.once('drain', () => input.resume()); } } catch { /* it ended */ } };
  const show = (line) => { if (!output.write(line)) { cur.child.stdout.pause(); output.once('drain', () => cur.child.stdout.resume()); } };

  // A line from a claude.
  function fromClaude(c, line) {
    const d = parse(line);
    if (c.held) {
      // Made ready unseen: the answers to what was sent again are kept from the editor, everything else waits.
      const id = d?.type === 'control_response' ? d.response?.request_id : null;
      if (id && c.waiters.has(id)) { const w = c.waiters.get(id); c.waiters.delete(id); w(d.response); return; }
      // The editor's own MCP servers answer the next claude as they answer any: its question goes to the editor now,
      // and the answer comes back to it (fromEditor). Any other question while unseen, and the save is taken back.
      if (d?.type === 'control_request' && typeof d.request_id === 'string') {
        if (d.request?.subtype === 'mcp_message' && !c.asks.has(d.request_id)) { c.asks.add(d.request_id); show(line); return; }
        c.refused = true;
        for (const w of c.waiters.values()) w(null);
        c.waiters.clear();
        return;
      }
      c.held.push(line);
      return;
    }
    show(line);
    note(d);
  }

  // What the pipe tells about the conversation, from claude's side.
  function note(d) {
    if (!d) return;
    if (d.type === 'result') { open = Math.max(0, open - 1); candidate = null; }
    else if (d.type === 'assistant' || d.type === 'stream_event') candidate = null;
    else if (d.type === 'control_request' && typeof d.request_id === 'string') pendingFromClaude.add(d.request_id);
    else if (d.type === 'control_response' && typeof d.response?.request_id === 'string') pendingFromEditor.delete(d.response.request_id);
    else if (d.type === 'control_cancel_request' && typeof d.request_id === 'string') pendingFromClaude.delete(d.request_id);
    else if (d.type === 'rate_limit_event') { try { limits(limitsFromEvent(d.rate_limit_info)); } catch { /* not kept */ } }
    if (d.type === 'system' && typeof d.permissionMode === 'string') mode = d.permissionMode;
    // After a save the next claude says its own id in its init; the editor takes it from there (sessionIdArrived).
    if (d.type === 'system' && d.subtype === 'init' && typeof d.session_id === 'string') {
      if (oldId && d.session_id !== oldId) newId = d.session_id;
      seenId = d.session_id;
    }
  }

  // A line from the editor.
  function fromEditor(line) {
    let d = parse(line);
    // The answer to a question the next claude asked while it was made ready (above).
    if (swap?.next && d?.type === 'control_response' && swap.next.asks.delete(d.response?.request_id)) { send(swap.next, line); return; }
    if (d?.type === 'control_response' && dropped.delete(d.response?.request_id)) return;
    if (swap) { swap.queue.push(line); return; }
    // After a save the editor may still name the old session; claude hears the new one.
    if (d && oldId && newId && d.session_id === oldId) { d = { ...d, session_id: newId }; line = lineOf(d); }
    track(d, line);
    send(cur, line);
  }
  function track(d, line) {
    if (!d) { stop(); return; } // a line that is not JSON: not a conversation this understands
    if (d.type === 'user') {
      const idle = open === 0 && !pendingFromEditor.size && !pendingFromClaude.size;
      const texts = textsOf(d);
      // A command (/model, /clear, ...) may change what a next claude would need: saving stops for this run.
      if (texts.some((t) => t.trim().startsWith('/'))) stop();
      candidate = idle && !stopped && d.parent_tool_use_id == null ? { d, texts, line } : null;
      open += 1;
      return;
    }
    // What only asks, answers or keeps the line alive leaves the message that started the turn as it is.
    if (d.type === 'control_request') {
      const sub = d.request?.subtype;
      if (typeof d.request_id === 'string') pendingFromEditor.add(d.request_id);
      if (!ASKS.has(sub) || sub === 'interrupt') candidate = null;
      if (REPLAY.has(sub)) setup.push(d);
      else if (!ASKS.has(sub)) stop();
      return;
    }
    if (d.type === 'control_response') { if (typeof d.response?.request_id === 'string') pendingFromClaude.delete(d.response.request_id); return; }
    if (d.type === 'control_cancel_request' || QUIET_TYPES.has(d.type)) return;
    candidate = null;
    stop();
  }

  // ---------- the save ----------
  // Whether the request belongs to the message that just started a turn between turns, with nothing else going on.
  function fits(req) {
    if (stopped || !candidate || open !== 1 || pendingFromEditor.size || pendingFromClaude.size) return false;
    const p = typeof req.prompt === 'string' ? req.prompt.trim() : '';
    return !!p && candidate.texts.some((t) => t.trim() === p);
  }

  async function trySave(req) {
    if (!fits(req)) { answer(dir, req.id, false); return; }
    const cand = candidate, message = candidate.d, raw = candidate.line;
    const r = prepareSave({ req, dir, env, bin, childPid: cur.child.pid, passed, seq: n + 1, ledger, argsOf: (continued) => (continued ? [...plan.base, '--resume', continued] : [...plan.base]) });
    if (!r) return;
    n += 1;
    swap = { queue: [] };
    let next = null;
    const undo = (why) => {
      void why;
      const files = takeBack(r, { dir, passed });
      if (next) {
        next.retired = true;
        for (const id of next.asks) dropped.add(id);
        try { next.child.kill('SIGTERM'); } catch { /* gone */ }
        next.exited.then(files);
      } else files();
      answer(dir, r.id, false);
      const queued = swap.queue;
      swap = null;
      for (const line of queued) fromEditor(line);
      if (inputEnded) endInput();
    };
    try {
      next = start(r.args, r.noteFile);
      next.held = [];
      swap.next = next;
      // What set the session up, sent again in order; each must be answered with success before the deadline.
      const deadline = (Number.isSafeInteger(req.at) ? req.at : 0) + WAIT.verdict - 250;
      const sent = [...setup];
      if (mode && !sent.some((d) => d.request?.subtype === 'set_permission_mode' && d.request.mode === mode)) sent.push({ type: 'control_request', request_id: 'mode', request: { subtype: 'set_permission_mode', mode } });
      let ok = sent.length > 0 && sent[0].request?.subtype === 'initialize';
      for (let i = 0; ok && i < sent.length; i++) {
        const id = `samlify-${n}-${i}`;
        const got = new Promise((resolve) => next.waiters.set(id, resolve));
        send(next, lineOf({ ...sent[i], request_id: id }));
        const left = deadline - Date.now();
        const res = left > 0 ? await Promise.race([got, next.exited.then(() => null), sleep(left).then(() => null)]) : null;
        ok = res?.subtype === 'success' && !next.refused;
      }
      // Its questions to the editor's MCP servers answered too, within the same time.
      while (ok && next.asks.size && Date.now() < deadline) await sleep(WAIT.poll / 2);
      ok = ok && !next.asks.size && !next.refused;
      // The editor must not have sent anything meanwhile but what asks for nothing, and the hook must still wait.
      const calm = swap.queue.every((l) => { const d = parse(l); return d && (QUIET_TYPES.has(d.type) || (d.type === 'control_request' && ASKS.has(d.request?.subtype) && d.request?.subtype !== 'interrupt')); });
      if (!ok || !calm || candidate !== cand || stopped || inputEnded || ended || !inTime(req)) { undo('not ready'); return; }
    } catch { undo('error'); return; }

    // Committed: the old claude ends unseen, the next one takes over with the message the person sent.
    r.commit();
    const old = cur;
    old.retired = true;
    try { old.child.kill('SIGTERM'); } catch { /* gone */ }
    Promise.race([old.exited, sleep(WAIT.exit)]).then(() => { try { answer(dir, r.id, true); } catch { /* the hook gives up */ } });
    old.exited.then(r.clear);
    const held = next.held;
    next.held = null;
    cur = next;
    // The old session's id, as the editor knows it, stands for the next one until the editor learns the new id.
    oldId = seenId;
    newId = r.continued ?? null;
    if (plan.save) try { writeRun(dir, { wrapper: process.pid, child: cur.child.pid, passed }); } catch { stop(); }
    for (const line of held) { show(line); note(parse(line)); }
    open = 0; candidate = null; pendingFromEditor.clear(); pendingFromClaude.clear();
    track(message, raw);
    candidate = null;
    send(cur, oldId && newId && message.session_id === oldId ? lineOf({ ...message, session_id: newId }) : raw);
    const queued = swap.queue;
    swap = null;
    for (const line of queued) fromEditor(line);
    if (inputEnded) endInput();
  }

  // ---------- run ----------
  let cur = start(args, null);
  if (plan.save) try { writeRun(dir, { wrapper: process.pid, child: cur.child.pid, passed }); } catch { plan.save = false; }
  if (!plan.save) stopped = true;

  const inLines = new Lines();
  const endInput = () => { if (swap) return; const rest = inLines.rest(); if (rest) fromEditor(rest); try { cur.child.stdin.end(); } catch { /* gone */ } };
  input.on('data', (chunk) => { for (const line of inLines.push(chunk)) fromEditor(line); });
  input.on('end', () => { inputEnded = true; endInput(); });
  input.on('error', () => { inputEnded = true; endInput(); });
  output.on?.('error', () => { /* the editor closed its end */ });

  const forward = (sig) => () => { ended = true; for (const c of [cur, swap?.next]) if (c) try { c.child.kill(sig); } catch { /* gone */ } };
  const handlers = SIGNALS.map((s) => [s, forward(s)]);
  for (const [s, h] of handlers) process.on(s, h);

  try {
    for (;;) {
      const c = cur;
      let done = null;
      c.exited.then((x) => { done = x; });
      while (!done && cur === c) {
        await sleep(WAIT.poll * 2);
        if (done || !plan.save || ended || swap || cur !== c) continue;
        const req = takeRequest(dir);
        if (!req) continue;
        if (stopped) { answer(dir, req.id, false); continue; }
        try { await trySave(req); } catch { answer(dir, req.id, false); stop(); }
      }
      if (cur !== c) continue;
      // Whatever is left of its last line, then the same ending as claude's.
      const rest = c.lines.rest();
      if (rest && !c.retired) output.write(rest);
      return done;
    }
  } finally {
    for (const [s, h] of handlers) process.off(s, h);
  }
}
