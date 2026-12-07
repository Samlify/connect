// The editor wrapper (bin/samlify-ext.mjs, src/stream.mjs): the Claude Code extension in VS Code and Cursor talks to its
// claude in JSON lines through it. Without a save every byte passes unchanged both ways; a save happens only between
// turns, the next claude gets the editor's set-up again and the message, and the editor never sees the old claude's
// end, the answers to what was sent again, or a second answer. Every name and text is SYNTHETIC.
// node --test test/ext.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './helpers.mjs';
import { planStream, Lines } from '../src/stream.mjs';
import { readLimits } from '../src/limits.mjs';

const EXT = path.join(ROOT, 'bin', 'samlify-ext.mjs');
const STUB = path.join(ROOT, 'test', 'stub-stream-claude.mjs');
const BASE = ['--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--model', 'stub-model', '--permission-prompt-tool', 'stdio', '--setting-sources=user,project,local', '--permission-mode', 'default'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 10_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (fn()) return true; return fn(); };

function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-ext-'));
  const log = path.join(h, 'log');
  fs.mkdirSync(log);
  return { h, log, env: { ...process.env, HOME: h, SAMLIFY_CONNECT_HOME: path.join(h, 'connect'), CLAUDE_CONFIG_DIR: path.join(h, 'claude'), SAMLIFY_AUTOUPDATE: '0', STUB_LOG: log } };
}
const starts = (log) => fs.readdirSync(log).filter((f) => f.endsWith('.json')).map((f) => ({ pid: Number(f.slice(0, -5)), ...JSON.parse(fs.readFileSync(path.join(log, f), 'utf8')) }));
const inOf = (log, pid) => { try { return fs.readFileSync(path.join(log, `${pid}.in`), 'utf8'); } catch { return ''; } };
const outOf = (log, pid) => { try { return fs.readFileSync(path.join(log, `${pid}.out`), 'utf8'); } catch { return ''; } };

// The editor's side: runs the wrapper the way the extension does, `<wrapper> <its claude> <arguments>`.
function editor(env, args = BASE) {
  const child = spawn(process.execPath, [EXT, STUB, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const got = { out: Buffer.alloc(0), err: '' };
  child.stdout.on('data', (c) => { got.out = Buffer.concat([got.out, c]); });
  child.stderr.on('data', (c) => { got.err += c; });
  const exited = new Promise((r) => child.on('exit', (code, signal) => r({ code, signal })));
  const lines = () => got.out.toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const results = () => lines().filter((d) => d.type === 'result');
  return { child, got, exited, lines, results, write: (s) => child.stdin.write(s) };
}
const init = (id = 'ed-init-1') => JSON.stringify({ request_id: id, type: 'control_request', request: { subtype: 'initialize', systemPrompt: [''], hooks: { UserPromptSubmit: [{ hookCallbackIds: ['hook_0'] }] } } }) + '\n';
const user = (text, session_id = '') => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id }) + '\n';

test('the editor\'s arguments: JSON mode is found in both spellings, the session flags stay out of a next start, and anything not known means no save', () => {
  const p = planStream([...BASE, '--resume=8f0c6a52-0000-4000-8000-000000000001', '--mcp-config', '{"mcpServers":{}}', '--fork-session']);
  assert.equal(p.stream, true);
  assert.equal(p.save, true);
  assert.ok(!p.base.some((a) => a.startsWith('--resume') || a === '--fork-session'));
  assert.deepEqual(p.base.slice(-2), ['--mcp-config', '{"mcpServers":{}}']);
  assert.equal(planStream(['--output-format=stream-json', '--input-format=stream-json']).save, true);
  assert.equal(planStream([...BASE, '--max-turns=3']).save, false);
  assert.equal(planStream([...BASE, '--no-session-persistence']).save, false);
  assert.equal(planStream([...BASE, '--replay-user-messages']).save, false);
  assert.equal(planStream([...BASE, 'stray']).save, false);
  assert.equal(planStream(['--version']).stream, false);
  assert.equal(planStream(['-p', 'hello', '--output-format', 'stream-json']).stream, false);
});

test('lines are never cut in two, whatever the chunks', () => {
  const text = Buffer.from('{"a":1}\n{"b":"två ord"}\n\n{"c":3}\n{"tail":', 'utf8');
  for (let size = 1; size <= text.length; size++) {
    const l = new Lines();
    const got = [];
    for (let i = 0; i < text.length; i += size) got.push(...l.push(text.subarray(i, i + size)));
    const rest = l.rest();
    assert.equal(Buffer.concat([...got, rest ?? Buffer.alloc(0)]).toString('utf8'), text.toString('utf8'));
    assert.deepEqual(got.map((b) => b.toString('utf8')), ['{"a":1}\n', '{"b":"två ord"}\n', '\n', '{"c":3}\n']);
  }
});

test('without a save every byte passes both ways unchanged, in odd chunks, and claude\'s exit code comes back', async () => {
  const t = home();
  const e = editor({ ...t.env, STUB_LIMITS: '1' });
  const sent = init() + user('Första frågan om stubben, tack.') + user('A second question, unicode: å ä ö ✓');
  // Cut mid-line and mid-character.
  const bytes = Buffer.from(sent, 'utf8');
  const cuts = [5, 17, 18, 90, 91, 150, bytes.length];
  let from = 0;
  for (const c of cuts) { e.write(bytes.subarray(from, c)); from = c; await sleep(30); }
  await waitFor(() => e.results().length === 2);
  e.child.stdin.end();
  const done = await e.exited;
  assert.equal(done.code, 0);
  const [s] = starts(t.log);
  assert.equal(starts(t.log).length, 1);
  assert.deepEqual(s.argv, BASE);
  assert.equal(inOf(t.log, s.pid), sent);
  assert.equal(e.got.out.toString('utf8'), outOf(t.log, s.pid));
  // The plan's weekly numbers were kept from the stream: numbers only.
  assert.deepEqual(Object.keys(readLimits(t.env.SAMLIFY_CONNECT_HOME)), ['seven_day']);
  assert.equal(readLimits(t.env.SAMLIFY_CONNECT_HOME).seven_day.resets, 1796691600);
  assert.equal(readLimits(t.env.SAMLIFY_CONNECT_HOME).seven_day.used, 33);
});

test('a save between turns: the next claude gets the set-up and the message, the editor sees one answer per turn, never the old claude\'s end, and the old id it still sends goes to the new session', async () => {
  const t = home();
  const e = editor({ ...t.env, STUB_SAVE_ON: 'Now the long session goes on here.' });
  e.write(init());
  e.write(user('The first question in this chat.'));
  await waitFor(() => e.results().length === 1);
  const oldId = e.lines().find((d) => d.type === 'system' && d.subtype === 'init').session_id;
  e.write(user('Now the long session goes on here.', oldId));
  await waitFor(() => e.results().length === 2, 15_000);
  assert.equal(e.results().length, 2);
  const born = (s) => fs.statSync(path.join(t.log, `${s.pid}.json`)).mtimeMs;
  const all = starts(t.log).sort((a, b) => born(a) - born(b));
  assert.equal(all.length, 2, 'one next claude');
  const [first, next] = all;
  // The next claude starts with the editor's own arguments, minus none here (no session flag was given), and the note.
  assert.deepEqual(next.argv, BASE);
  assert.ok(next.note, 'the note goes with it');
  // It got the editor's initialize again first (under Samlify's own request id), then the mode, then the message.
  const nextIn = inOf(t.log, next.pid).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(nextIn[0].type, 'control_request');
  assert.equal(nextIn[0].request.subtype, 'initialize');
  assert.deepEqual(nextIn[0].request, JSON.parse(init()).request);
  assert.notEqual(nextIn[0].request_id, 'ed-init-1');
  assert.equal(nextIn.at(-1).type, 'user');
  assert.equal(nextIn.at(-1).message.content[0].text, 'Now the long session goes on here.');
  // The old claude never answered that message, and the editor saw none of its ending.
  assert.ok(!outOf(t.log, first.pid).includes('echo: Now the long'));
  assert.ok(!e.got.out.toString('utf8').includes('leak_after_end'));
  // One answer to the editor's initialize, none to the ones sent again.
  assert.equal(e.lines().filter((d) => d.type === 'control_response').length, 1);
  assert.equal(e.results()[1].result, 'echo: Now the long session goes on here.');
  // The next session says its own id; a message with the old id is sent on with the new one.
  const newId = e.lines().filter((d) => d.type === 'system' && d.subtype === 'init').at(-1).session_id;
  assert.notEqual(newId, oldId);
  e.write(user('A third question after the change.', oldId));
  await waitFor(() => e.results().length === 3);
  assert.equal(e.results()[2].got_session, newId);
  assert.equal(e.results()[2].session_id, newId);
  e.child.stdin.end();
  assert.equal((await e.exited).code, 0);
  // The save was counted in the ledger the saving reads.
  const ledger = fs.readFileSync(path.join(t.env.SAMLIFY_CONNECT_HOME, 'save-ledger.jsonl'), 'utf8');
  assert.match(ledger, /"kind":"save"/);
});

test('nothing saves mid-turn: a request while an answer is being written is refused, and no second claude starts', async () => {
  const t = home();
  const e = editor({ ...t.env, STUB_SAVE_ON: 'A question that is answered while it asks.', STUB_MID_TURN_SAVE: '1' });
  e.write(init());
  e.write(user('A first question before it.'));
  await waitFor(() => e.results().length === 1);
  e.write(user('A question that is answered while it asks.'));
  await waitFor(() => e.results().length === 2, 15_000);
  assert.equal(starts(t.log).length, 1);
  assert.equal(e.results()[1].result, 'echo: A question that is answered while it asks.');
  e.child.stdin.end();
  await e.exited;
});

test('a message sent while a turn runs is never saved, nor is one after a command', async () => {
  const t = home();
  const e = editor({ ...t.env, STUB_SAVE_ON: 'The queued message that asks to save.' });
  e.write(init());
  // Both at once: the second arrives while the first one's turn runs.
  e.write(user('The first of two messages sent together.') + user('The queued message that asks to save.'));
  await waitFor(() => e.results().length === 2, 15_000);
  assert.equal(starts(t.log).length, 1);
  e.child.stdin.end();
  await e.exited;

  const t2 = home();
  const e2 = editor({ ...t2.env, STUB_SAVE_ON: 'After a command this asks to save.' });
  e2.write(init());
  e2.write(user('/model stub-other'));
  await waitFor(() => e2.results().length === 1);
  e2.write(user('After a command this asks to save.'));
  await waitFor(() => e2.results().length === 2, 15_000);
  assert.equal(starts(t2.log).length, 1);
  e2.child.stdin.end();
  await e2.exited;
});

test('a next claude too slow to be ready is taken back: the old one answers, nothing is lost', async () => {
  const t = home();
  const e = editor({ ...t.env, STUB_SAVE_ON: 'This one would save if the next were quick.', STUB_SLOW_INIT: '6000' });
  e.write(init());
  e.write(user('A first question to start.'));
  await waitFor(() => e.results().length === 1);
  // The slow initialize only matters for the next claude: the first one has answered it already.
  e.write(user('This one would save if the next were quick.'));
  await waitFor(() => e.results().length === 2, 20_000);
  assert.equal(e.results()[1].result, 'echo: This one would save if the next were quick.');
  assert.ok(!e.got.out.toString('utf8').includes('leak_after_end'));
  e.child.stdin.end();
  assert.equal((await e.exited).code, 0);
});

test('not the JSON conversation (a version check): claude runs on the editor\'s own pipes and its output and code come back', async () => {
  const t = home();
  const r = spawn(process.execPath, [EXT, STUB, '--version'], { env: t.env });
  let out = '';
  r.stdout.on('data', (c) => { out += c; });
  const code = await new Promise((ok) => r.on('exit', ok));
  assert.equal(code, 0);
  assert.equal(out, '2.1.334 (Claude Code)\n');
});

test('the editor\'s records count as the same settings: its Claude Code writes the mode on each message, not as permission-mode lines (measured 2 Dec 2026), so a long editor chat can save; a mode change in it still means no', async () => {
  const { sessionNow } = await import('../src/session.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-rec-'));
  const file = path.join(dir, 'rec.jsonl');
  const u = (mode, text) => ({ type: 'user', permissionMode: mode, entrypoint: 'claude-vscode', message: { role: 'user', content: text }, uuid: `u-${text.length}`, parentUuid: null });
  const a = { type: 'assistant', requestedModel: 'stub-model', effort: 'medium', message: { model: 'stub-model', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5, output_tokens: 3 } } };
  fs.writeFileSync(file, [u('bypassPermissions', 'The first message of this chat.'), a, u('bypassPermissions', 'The second message of this chat.'), a].map((d) => JSON.stringify(d)).join('\n') + '\n');
  const s = sessionNow(file);
  assert.equal(s.ok, true);
  assert.equal(s.same, true);
  fs.appendFileSync(file, [u('plan', 'A third message, in another mode.'), a].map((d) => JSON.stringify(d)).join('\n') + '\n');
  assert.equal(sessionNow(file).same, false);
});

test('a helper still running holds the save until its report is in: in a terminal Claude Code sends every helper to the background, also with run_in_background false (2.1.335, 6 Dec 2026); a resumed one, and one that cannot be named, hold it too', async () => {
  const { sessionNow } = await import('../src/session.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-rec-'));
  const file = path.join(dir, 'rec.jsonl');
  const cache = path.join(dir, 'cache.json');
  const add = (...ds) => fs.appendFileSync(file, ds.map((d) => JSON.stringify(d)).join('\n') + '\n');
  const usage = { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5, output_tokens: 3 };
  const said = (content, stop = 'end_turn') => ({ type: 'assistant', requestedModel: 'stub-model', effort: 'medium', message: { model: 'stub-model', stop_reason: stop, content, usage } });
  const call = (id, name, input) => said([{ type: 'tool_use', id, name, input }], 'tool_use');
  const result = (id, r, is_error = false) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'x', is_error }] }, toolUseResult: r });
  const done = (id, status = 'completed') => ({ type: 'user', message: { role: 'user', content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>done</summary>\n</task-notification>` } });
  const prompt = { type: 'user', permissionMode: 'default', message: { role: 'user', content: 'Build the shop.' } };
  const end = said([{ type: 'text', text: 'Started.' }]);
  const now = () => sessionNow(file, { cache });

  add(prompt, call('t1', 'Agent', { prompt: 'step 1', run_in_background: false }), result('t1', { isAsync: true, status: 'async_launched', agentId: 'a1' }), end);
  assert.equal(now().ended, true);
  assert.equal(now().background, true, 'the turn ended while a1 runs');
  add(done('a1'), end);
  assert.equal(now().background, false, 'a1 reported back');

  add(call('t2', 'SendMessage', { to: 'a1', message: 'step 2' }), result('t2', { success: true, message: 'Message queued for delivery to a1.', pin: { id: 'a1' } }), end);
  assert.equal(now().background, true, 'a1 resumed');
  add(done('a1', 'failed'), end);
  assert.equal(now().background, false);

  add(call('t3', 'Agent', { prompt: 'step 3' }), result('t3', { isAsync: false, status: 'completed', content: [] }), end);
  assert.equal(now().background, false, 'a helper that ran inside the turn is done');
  add(call('t4', 'Agent', { prompt: 'step 4' }), result('t4', 'refused', true), end);
  assert.equal(now().background, false, 'a refused start started nothing');
  assert.equal(sessionNow(file).background, false, 'the same without the cache');

  add(call('t5', 'Agent', { prompt: 'step 5' }), result('t5', { isAsync: true, status: 'async_launched' }), end, done('a1'), end);
  assert.equal(now().background, true, 'a start without a name holds for good');
  assert.equal(sessionNow(file).background, true);
});
