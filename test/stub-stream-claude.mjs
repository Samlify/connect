#!/usr/bin/env node
// A STUB of Claude Code in the editor's JSON mode (--input-format and --output-format stream-json), for the editor
// wrapper's tests: no model, no network, nothing of the person's. Like Claude Code 2.1.334 as measured on 2 Dec 2026:
// it answers control requests with a control_response holding the same request_id, and for each user message it says
// a system init with its session id, an assistant message and a result.
//
// It also plays the recall hook: when a message's text equals STUB_SAVE_ON and the editor wrapper set SAMLIFY_RUN, it
// asks for a save (pace.mjs) the way the hook does, before answering, and waits for the verdict; on yes it waits to be
// ended. STUB_MID_TURN_SAVE: it asks while its answer is already being written (mid-turn), which must never save.
// STUB_LIMITS: a rate_limit_event before the first answer. STUB_SLOW_INIT: ms before it answers initialize.
// STUB_LOG: a folder; each start writes <pid>.json with its argv and appends every line it reads to <pid>.in and every
// byte it writes to <pid>.out. On SIGTERM it writes one line that must never reach the editor, then exits 143.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { requestSave, verdictOf } from '../src/pace.mjs';

const argv = process.argv.slice(2);
if (argv[0] === '--version') { process.stdout.write(`${process.env.STUB_VERSION || '2.1.334'} (Claude Code)\n`); process.exit(0); }
const log = process.env.STUB_LOG;
const pid = process.pid;
if (log) fs.writeFileSync(path.join(log, `${pid}.json`), JSON.stringify({ argv, note: process.env.SAMLIFY_NOTE ?? null }));
const resumeAt = argv.findIndex((a) => a === '--resume' || a.startsWith('--resume='));
const session = resumeAt >= 0 ? (argv[resumeAt].includes('=') ? argv[resumeAt].split('=')[1] : argv[resumeAt + 1]) : crypto.randomUUID();
const out = (d) => { const s = typeof d === 'string' ? d : JSON.stringify(d) + '\n'; if (log) fs.appendFileSync(path.join(log, `${pid}.out`), s); process.stdout.write(s); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.on('SIGTERM', () => { out({ type: 'system', subtype: 'leak_after_end', session_id: session }); process.exit(143); });

let mode = 'default';
let busy = Promise.resolve();
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf8');
  for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (log) fs.appendFileSync(path.join(log, `${pid}.in`), line + '\n');
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    busy = busy.then(() => handle(d));
  }
});
process.stdin.on('end', () => { busy.then(() => process.exit(0)); });

const textOf = (d) => (typeof d.message?.content === 'string' ? d.message.content : (d.message?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'));

async function handle(d) {
  if (d.type === 'control_request') {
    if (d.request?.subtype === 'initialize' && process.env.STUB_SLOW_INIT) await sleep(Number(process.env.STUB_SLOW_INIT));
    if (d.request?.subtype === 'set_permission_mode') mode = d.request.mode;
    out({ type: 'control_response', response: { subtype: 'success', request_id: d.request_id, response: d.request?.subtype === 'initialize' ? { commands: [], pid } : {} } });
    return;
  }
  if (d.type !== 'user') return;
  const text = textOf(d);
  out({ type: 'system', subtype: 'init', session_id: session, permissionMode: mode, model: 'stub' });
  if (process.env.STUB_LIMITS) out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1796691600, rateLimitType: 'seven_day', unifiedWindows: { seven_day: { utilization: 0.33, resetsAt: 1796691600 } } }, uuid: crypto.randomUUID(), session_id: session });
  const dir = process.env.SAMLIFY_RUN;
  const ask = async () => {
    const id = requestSave(dir, { at: Date.now(), started: Date.now(), pid, prompt: text, note: 'Note: earlier turns were about the stub.', from: session, turns: 2, wasPassed: false, minTurns: 1 });
    const v = id ? await verdictOf(dir, id, 6000) : null;
    if (v?.saved) { await sleep(60_000); }
  };
  if (dir && text === process.env.STUB_SAVE_ON && !process.env.STUB_MID_TURN_SAVE) await ask();
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `echo: ${text}` }] }, parent_tool_use_id: null, session_id: session });
  if (dir && text === process.env.STUB_SAVE_ON && process.env.STUB_MID_TURN_SAVE) await ask();
  out({ type: 'result', subtype: 'success', result: `echo: ${text}`, session_id: session, got_session: d.session_id ?? null });
}
