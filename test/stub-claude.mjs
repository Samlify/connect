#!/usr/bin/env node
// A STUB of Claude Code for the tests: no model, no network, nothing of the person's. It reads Claude Code's options the
// way the tests need (-p, --resume, --output-format json, --settings, --, a first message), writes a session file
// where Claude Code writes it (CLAUDE_CONFIG_DIR/projects/<folder>/<id>.jsonl) with usage counts, and runs the hooks
// of its settings the way Claude Code runs them (JSON on stdin, SessionStart, UserPromptSubmit and SessionEnd). On
// SIGTERM it stops a hook that is still running, runs SessionEnd and exits 143, as Claude Code 2.1.332 was measured to.
//
// Its "model" only looks things up in what it was given (the session so far and the hooks' context), so a fact the
// note leaves out is answered "unknown". Usage: tokens = (STUB_BASE + characters of the context / 4).
// Env: STUB_LOG (one JSON line per start: argv and the Samlify env), STUB_IGNORE_TERM, STUB_TOOL_LAST (every answer
// ends in a tool call, as mid-tool), STUB_WARN (a warning printed at start), STUB_BASE, STUB_BAD_USAGE (a count that
// does not read), STUB_ODD_LINE (a line in the record that is not JSON, so a save cannot continue it), STUB_END_TEXT
// (printed when asked to end, as Claude Code prints its "Resume this session" line), STUB_VERSION (the version it says
// and writes, default 2.1.334), STUB_IGNORE_BOUNDARY (a version that does not read a compact_boundary: its "model" is
// given the whole record). With -p and ANTHROPIC_BASE_URL on this computer it sends its context to that Messages API
// and answers with what comes back, as the update check (src/guard.mjs) needs.
//
// Like Claude Code 2.1.334 (measured 2 Dec 2026): conversation lines span uuid and parentUuid; --resume of a record
// with a compact_boundary gives the "model" only what follows the last boundary, adds a stand-in answer when the record
// ends in a user line, and writes the mode lines again; a start in a folder that Claude Code's config does not trust
// (it or a folder above it) shows the trust question first (here printed, then taken as yes).

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const argv = process.argv.slice(2);
const VERSION = process.env.STUB_VERSION || '2.1.334';
if (argv[0] === '--version' || argv[0] === '-v') { process.stdout.write(`${VERSION} (Claude Code)\n`); process.exit(0); }
const opt = { print: false, resume: null, json: false, settings: [], prompt: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--') { opt.prompt = argv.slice(i + 1).join(' '); break; }
  if (a === '-p' || a === '--print') opt.print = true;
  else if (a === '--resume' || a === '-r') opt.resume = argv[++i];
  else if (a === '--output-format') opt.json = argv[++i] === 'json';
  else if (a === '--settings') opt.settings.push(argv[++i]);
  else if (['--model', '--effort', '--permission-mode', '--allowedTools', '--add-dir', '--name', '-n'].includes(a)) i++;
  else if (a.startsWith('-')) continue;
  else opt.prompt = a;
}
if (process.env.STUB_LOG) fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ pid: process.pid, argv, run: process.env.SAMLIFY_RUN ?? null, note: process.env.SAMLIFY_NOTE ?? null }) + '\n');
if (process.env.STUB_WARN) process.stderr.write(process.env.STUB_WARN + '\n');

const home = process.env.CLAUDE_CONFIG_DIR;
const cwd = process.cwd();
const id = opt.resume || crypto.randomUUID();
const file = path.join(home, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl');
fs.mkdirSync(path.dirname(file), { recursive: true });
const BASE = Number(process.env.STUB_BASE || 20000);
const now = () => new Date().toISOString();
const CHAIN = new Set(['user', 'assistant', 'attachment', 'system']);
let lastUuid = null;
const put = (o) => {
  const chain = CHAIN.has(o.type) ? { parentUuid: lastUuid, uuid: crypto.randomUUID(), isSidechain: false, userType: 'external', version: VERSION } : {};
  if (chain.uuid) lastUuid = chain.uuid;
  fs.appendFileSync(file, JSON.stringify({ ...chain, sessionId: id, cwd, timestamp: now(), ...o }) + '\n');
};
function trusted() {
  let projects = {};
  try { projects = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).projects ?? {}; } catch { /* none */ }
  for (let d = fs.realpathSync(cwd); ; d = path.dirname(d)) {
    if (projects[d]?.hasTrustDialogAccepted === true) return true;
    if (path.dirname(d) === d) return false;
  }
}

function hooksOf(event) {
  const out = [];
  const sources = [path.join(home, 'settings.json'), ...opt.settings];
  for (const s of sources) {
    let j;
    try { j = JSON.parse(s.trim().startsWith('{') ? s : fs.readFileSync(s, 'utf8')); } catch { continue; }
    for (const g of j?.hooks?.[event] ?? []) for (const h of g.hooks ?? []) if (h.type === 'command') out.push(h.command);
  }
  return out;
}
const running = new Set();
function runHooks(event, payload) {
  const input = JSON.stringify({ session_id: id, transcript_path: file, cwd, hook_event_name: event, ...payload });
  return Promise.all(hooksOf(event).map((command) => new Promise((resolve) => {
    const c = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'inherit'] });
    running.add(c);
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('close', () => {
      running.delete(c);
      // STUB_SHOWN: the lines a hook shows the person (systemMessage), one per line, so a test can count them.
      if (process.env.STUB_SHOWN) try { const m = JSON.parse(out)?.systemMessage; if (m) fs.appendFileSync(process.env.STUB_SHOWN, m + '\n'); } catch { /* not JSON */ }
      resolve(out);
    });
    c.stdin.end(input);
  })));
}
const contextOf = (outs, event) => outs.map((o) => { try { const j = JSON.parse(o); return j?.hookSpecificOutput?.hookEventName === event ? j.hookSpecificOutput.additionalContext : null; } catch { return o.trim() || null; } }).filter(Boolean);

let ending = false;
async function end(code) {
  if (ending) return;
  ending = true;
  for (const c of running) c.kill('SIGTERM');
  await Promise.race([runHooks('SessionEnd', { reason: code === 143 ? 'other' : 'prompt_input_exit' }), new Promise((r) => setTimeout(r, 1500))]);
  process.exit(code);
}
process.on('SIGTERM', () => { if (process.env.STUB_END_TEXT) process.stdout.write(`${process.env.STUB_END_TEXT} ${id}\n`); if (process.env.STUB_SLOW_TERM) setTimeout(() => end(143), Number(process.env.STUB_SLOW_TERM)); else if (!process.env.STUB_IGNORE_TERM) end(143); });

// Everything this session was given, as text: what the "model" can look things up in. After a summary point, only what
// follows the last boundary.
function context() {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* new */ }
  const b = process.env.STUB_IGNORE_BOUNDARY ? -1 : text.lastIndexOf('"subtype":"compact_boundary"');
  return b < 0 ? text : text.slice(text.lastIndexOf('\n', b) + 1);
}
let prevCtx = 0;
const isNew = !fs.existsSync(file);
let lastType = null;
if (!isNew) {
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    try { const d = JSON.parse(line); if (d.uuid && !d.isSidechain) { lastUuid = d.uuid; lastType = d.type; } } catch { /* skip */ }
  }
  for (const line of context().split('\n')) {
    try { const d = JSON.parse(line); const u = d.message?.usage; if (u && !d.samlifyCopy) prevCtx = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens; } catch { /* skip */ }
  }
}
let n = 0;
function answerLine(content, stop, usageAll) {
  const ctx = BASE + Math.ceil(context().length / 4);
  const fresh = Math.max(1, ctx - prevCtx);
  const usage = { input_tokens: Math.min(fresh, 50), cache_creation_input_tokens: Math.max(0, fresh - 50), cache_read_input_tokens: prevCtx, output_tokens: 20 };
  prevCtx = ctx;
  if (process.env.STUB_BAD_USAGE) usage.input_tokens = 'n/a';
  for (const k of Object.keys(usage)) usageAll[k] += Number(usage[k]) || 0;
  put({ type: 'assistant', requestedModel: 'stub-model', effort: 'medium', message: { id: `msg_stub_${id.slice(0, 8)}_${++n}`, role: 'assistant', content, stop_reason: stop, usage } });
}
const lastMatch = (re, text) => { let m, last = null; const g = new RegExp(re.source, 'g'); while ((m = g.exec(text))) last = m; return last; };

async function turn(prompt) {
  const outs = await runHooks('UserPromptSubmit', { prompt });
  if (ending) return null;
  for (const c of contextOf(outs, 'UserPromptSubmit')) put({ type: 'attachment', attachment: { type: 'hook_additional_context', content: c } });
  put({ type: 'user', message: { role: 'user', content: prompt } });
  const usage = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 };
  const tool = (name, input, isError = false) => {
    const tid = 'toolu_' + crypto.randomBytes(6).toString('hex');
    answerLine([{ type: 'tool_use', id: tid, name, input }], 'tool_use', usage);
    put({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: isError ? 'failed' : 'ok', is_error: isError }] } });
  };
  let m, text;
  const api = opt.print && /^http:\/\/127\.0\.0\.1:/.test(process.env.ANTHROPIC_BASE_URL ?? '')
    ? await fetch(`${process.env.ANTHROPIC_BASE_URL}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'stub-model', messages: [{ role: 'user', content: context() }] }) }).then((r) => r.json()).catch(() => null)
    : null;
  if (api) text = api.content?.map((b) => b.text).join('') ?? '';
  else if ((m = /code word for this project is ([\w-]+)/.exec(prompt))) text = 'OK';
  else if ((m = /^Fix the login bug in (\S+)/.exec(prompt))) { tool('Edit', { file_path: path.join(cwd, m[1]), old_string: 'a', new_string: 'b' }); text = 'DONE'; }
  else if ((m = /^Add the test (\S+) and run it with: (.+)$/.exec(prompt))) { tool('Write', { file_path: path.join(cwd, m[1]), content: 'test' }); tool('Bash', { command: m[2] }); text = 'PASS'; }
  else if ((m = /^Append the line (.+) to (\S+)/.exec(prompt))) { tool('Bash', { command: `echo '${m[1]}' >> ${m[2]}` }); text = `DONE ${m[1]}`; }
  else if (/Which file did we change for the login bug/.test(prompt)) { const f = lastMatch(/src\/auth\/[\w.-]+\.js/, context()); text = f ? f[0] : 'unknown'; }
  else if (/What is the project's code word/.test(prompt)) { const f = lastMatch(/code word for this project is ([\w-]+)/, context()); text = f ? f[1] : 'unknown'; }
  else if (/Run the test we added/.test(prompt)) { const f = lastMatch(/node (test\/[\w.-]+\.test\.js)/, context()); if (f) tool('Bash', { command: f[0] }); text = f ? 'PASS' : 'unknown'; }
  else if (/suspend yourself/.test(prompt)) { process.kill(process.pid, 'SIGTSTP'); text = 'back after the stop'; } // as Ctrl+Z
  else if (/ask permission/.test(prompt)) { process.stdout.write('Do you want to proceed? (y/n)\n'); text = 'asked'; }
  else text = `Noted: ${prompt.slice(0, 40)}`;
  if (process.env.STUB_TOOL_LAST) answerLine([{ type: 'tool_use', id: 'toolu_x' + n, name: 'Bash', input: { command: 'sleep 100' } }], 'tool_use', usage);
  else answerLine([{ type: 'text', text }], 'end_turn', usage);
  return { text, usage };
}

if (!opt.print && !trusted()) process.stdout.write('Quick safety check: Is this a project you trust? (stub)\n');
if (process.env.STUB_ODD_LINE && isNew) fs.appendFileSync(file, 'not json\n');
if (!isNew && lastType === 'user') put({ type: 'assistant', message: { id: crypto.randomUUID(), model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'No response requested.' }], stop_reason: 'stop_sequence', usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } });
put({ type: 'permission-mode', permissionMode: 'default' }); put({ type: 'mode', mode: 'normal' });
const startCtx = contextOf(await runHooks('SessionStart', { source: opt.resume ? 'resume' : 'startup' }), 'SessionStart');
for (const c of startCtx) put({ type: 'attachment', attachment: { type: 'hook_additional_context', content: c } });

if (opt.print) {
  const r = await turn(opt.prompt ?? '');
  if (!r) await new Promise(() => {}); // being ended
  if (opt.json) process.stdout.write(JSON.stringify({ type: 'result', result: r.text, session_id: id, usage: r.usage }) + '\n');
  else process.stdout.write(r.text + '\n');
  await end(0);
} else {
  const ask = async (p) => { process.stdout.write(`> ${p}\n`); const r = await turn(p); if (r) process.stdout.write(`${r.text}\n`); };
  if (opt.prompt) await ask(opt.prompt);
  const rl = readline.createInterface({ input: process.stdin });
  for await (const line of rl) { if (ending) break; if (line.trim()) await ask(line); }
  await end(0);
}
