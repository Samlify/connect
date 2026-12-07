// The reader (src/reader.mjs): a read-only agent on the smaller model in Claude Code's agents folder, added and taken
// out by Samlify only when it is ours, offered at session start only when Samlify is on there, and the check before an
// edit: a session that used the reader reads a file itself before it changes it. Every path and text is SYNTHETIC.
// node --test --test-concurrency=1 test/reader.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome, runBin } from './helpers.mjs';
import { READER, READER_TEXT, READER_TIP, STEPS_TIP, addReader, removeReader, readerFile, readerState, readerTip, setReaderOff, runGuard } from '../src/reader.mjs';
import { runStart, markWelcome, WELCOME_LINE } from '../src/hook.mjs';
import { setPaused, setExcluded } from '../src/off.mjs';
import { addHooks } from '../src/install.mjs';
import { contractOf } from '../src/update.mjs';

const THEIRS = '---\nname: samlify-reader\ndescription: my own\nmodel: opus\n---\nMine.\n';

test('the agent file: the smaller model, Read, Grep and Glob only, short findings; twice is once', () => {
  const { env } = tempHome();
  assert.deepEqual(addReader(env), { ok: true, state: 'ours' });
  const text = fs.readFileSync(readerFile(env), 'utf8');
  assert.equal(text, READER_TEXT);
  assert.equal(readerFile(env), path.join(env.CLAUDE_CONFIG_DIR, 'agents', 'samlify-reader.md'));
  const front = text.split('---')[1];
  assert.match(front, /^name: samlify-reader$/m);
  assert.match(front, /^model: haiku$/m);
  assert.match(front, /^tools: Read, Grep, Glob$/m, 'no Bash, Edit, Write or any other tool');
  assert.doesNotMatch(front, /permissionMode|effort|hooks|mcpServers|Bash|Edit|Write/);
  assert.match(text, /at most 25 lines/);
  assert.match(text, /never full files/);
  const at = fs.statSync(readerFile(env)).mtimeMs;
  assert.deepEqual(addReader(env), { ok: true, state: 'ours' });
  assert.equal(fs.statSync(readerFile(env)).mtimeMs, at, 'unchanged file not written again');
  // An older copy of ours is brought up to date.
  fs.writeFileSync(readerFile(env), READER_TEXT.replace('25 lines', '30 lines'));
  addReader(env);
  assert.equal(fs.readFileSync(readerFile(env), 'utf8'), READER_TEXT);
  assert.equal(removeReader(env), true);
  assert.equal(readerState(env), null);
});

test('an agent of the person\'s own with the same name is never written over or removed', () => {
  const { env } = tempHome();
  fs.mkdirSync(path.dirname(readerFile(env)), { recursive: true });
  fs.writeFileSync(readerFile(env), THEIRS);
  assert.deepEqual(addReader(env), { ok: false, state: 'theirs' });
  assert.equal(removeReader(env), true);
  assert.equal(setReaderOff(true, env), true);
  assert.equal(fs.readFileSync(readerFile(env), 'utf8'), THEIRS);
  assert.equal(readerTip('/work/a', env), null, 'theirs is never offered as ours');
});

test('the session start line: only when ours is there and Samlify is on in that folder', () => {
  const { env, home } = tempHome();
  const work = path.join(home, 'work'), other = path.join(home, 'other');
  for (const d of [work, other]) fs.mkdirSync(d, { recursive: true });
  assert.equal(readerTip(work, env), null, 'none before setup');
  addReader(env);
  assert.equal(readerTip(work, env), READER_TIP);
  assert.match(READER_TIP, /set no model/);
  assert.match(READER_TIP, /Read a file yourself before you edit it/);
  setExcluded(other, true, env);
  assert.equal(readerTip(fs.realpathSync(other), env), null, 'excluded project');
  assert.equal(readerTip(fs.realpathSync(work), env), READER_TIP);
  setPaused(true, env);
  assert.equal(readerTip(work, env), null, 'paused');
  setPaused(false, env);
  setReaderOff(true, env);
  assert.equal(readerState(env), null, 'off takes it out');
  assert.equal(readerTip(work, env), null);
  setReaderOff(false, env);
  assert.equal(readerState(env), null, 'on alone does not write outside Samlify\'s folder');
});

test('runStart: the lines ride along with the welcome, alone at every other start, never when paused or excluded', () => {
  const { env, home } = tempHome();
  addReader(env);
  const out = [];
  const start = (source) => { out.length = 0; const r = runStart({ input: JSON.stringify({ source, cwd: home, session_id: 's1' }), write: (s) => out.push(s), env, ledger: () => {} }); return { r, o: out.map((s) => JSON.parse(s)) }; };
  markWelcome(env);
  let { r, o } = start('startup');
  assert.equal(r, true);
  const both = `${READER_TIP}\n\n${STEPS_TIP}`;
  assert.deepEqual(o, [{ systemMessage: WELCOME_LINE, hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: both } }]);
  for (const source of ['startup', 'resume', 'clear', 'any other']) {
    ({ r, o } = start(source));
    assert.deepEqual(o, [{ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: both } }], source);
  }
  setPaused(true, env);
  ({ r, o } = start('resume'));
  assert.equal(r, false);
  assert.deepEqual(o, []);
  setPaused(false, env);
  removeReader(env);
  ({ r, o } = start('resume'));
  assert.deepEqual(o, [{ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: STEPS_TIP } }], 'without the reader the steps line alone');
  setExcluded(home, true, env);
  ({ r, o } = start('resume'));
  assert.equal(r, false, 'excluded: nothing');
});

// A session record like Claude Code 2.1.335 writes (measured 4 Dec 2026): the main session's Agent call with
// subagent_type, and the reader's own calls in its own file under subagents/.
function record(dir, calls) {
  const lines = calls.map((c, i) => JSON.stringify({ type: 'assistant', isSidechain: c.side === true, message: { id: `m${i}`, content: [{ type: 'tool_use', id: `t${i}`, name: c.name, input: c.input }] } }));
  const file = path.join(dir, 'session.jsonl');
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

function guardCase(calls, target = 'src/deep.js', extraEnv = (e) => e, extra = {}) {
  const { env, home } = tempHome();
  const cwd = path.join(home, 'proj');
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'src', 'deep.js'), 'export const answer = 42;\n');
  const transcript_path = record(home, calls(cwd));
  const out = [];
  const r = runGuard({ input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Edit', cwd, transcript_path, tool_input: { file_path: target }, ...extra }), write: (s) => out.push(s), env: extraEnv(env, cwd) });
  return { r, out: out.map((s) => JSON.parse(s)) };
}
const asked = { name: 'Agent', input: { description: 'find answer', subagent_type: READER, prompt: 'where is answer defined' } };

test('the check before an edit: after the reader, a file the main session never read is refused with a plain reason', () => {
  const { r, out } = guardCase((cwd) => [asked, { name: 'Bash', input: { command: `grep -rn answer ${cwd}` } }]);
  assert.equal(r, true);
  assert.equal(out[0].hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(out[0].hookSpecificOutput.permissionDecisionReason, 'Samlify: read src/deep.js yourself before you change it.');
});

test('the check lets the edit go when the main session read the file, showed it in the shell, or edited it before', () => {
  for (const seen of [
    (cwd) => ({ name: 'Read', input: { file_path: path.join(cwd, 'src/deep.js') } }),
    () => ({ name: 'Read', input: { file_path: 'src/deep.js', offset: 1, limit: 20 } }),
    () => ({ name: 'Bash', input: { command: 'sed -n 1,40p src/deep.js' } }),
    (cwd) => ({ name: 'Bash', input: { command: `cat ${path.join(cwd, 'src/deep.js')}` } }),
    (cwd) => ({ name: 'Edit', input: { file_path: path.join(cwd, 'src/deep.js'), old_string: 'a', new_string: 'b' } }),
  ]) {
    const { r, out } = guardCase((cwd) => [asked, seen(cwd)]);
    assert.equal(r, false);
    assert.deepEqual(out, []);
  }
});

test('the check never acts when the reader was not used, on a new file, when off, paused, excluded, or on a record it cannot read', () => {
  const none = (g) => { assert.equal(g.r, false); assert.deepEqual(g.out, []); };
  none(guardCase(() => [{ name: 'Bash', input: { command: 'ls' } }]));
  none(guardCase(() => [{ ...asked, input: { ...asked.input, subagent_type: 'Explore' } }]));
  none(guardCase(() => [asked], 'src/new-file.js'));
  none(guardCase(() => [asked], 'src/deep.js', (e) => { setReaderOff(true, e); return e; }));
  none(guardCase(() => [asked], 'src/deep.js', (e) => { setPaused(true, e); return e; }));
  none(guardCase(() => [asked], 'src/deep.js', (e, cwd) => { setExcluded(cwd, true, e); return e; }));
  const { env } = tempHome();
  assert.equal(runGuard({ input: 'not json', write: () => assert.fail('wrote'), env }), false);
  assert.equal(runGuard({ input: JSON.stringify({ tool_input: { file_path: '/x' }, transcript_path: '/nonexistent/s.jsonl', cwd: '/' }), write: () => assert.fail('wrote'), env }), false);
});

test('an edit inside an agent (a writer) is its own: the check stays out of it', () => {
  const { r, out } = guardCase((cwd) => [asked], 'src/deep.js', (e) => e, { agent_id: 'a1', agent_type: 'samlify-writer' });
  assert.equal(r, false);
  assert.deepEqual(out, []);
});

test('a read inside the reader itself does not count as the main session reading the file', () => {
  const { r, out } = guardCase((cwd) => [asked, { name: 'Read', side: true, input: { file_path: path.join(cwd, 'src/deep.js') } }]);
  assert.equal(r, true);
  assert.equal(out[0].hookSpecificOutput.permissionDecision, 'deny');
});

test('the commands: reader off and on, pause and resume, uninstall; theirs stays; guard runs from Claude Code', async () => {
  const { env, home } = tempHome();
  const settings = path.join(env.CLAUDE_CONFIG_DIR, 'settings.json');
  addHooks({ binPath: '/opt/samlify/bin/samlify-connect.mjs', file: settings });
  addReader(env);
  let r = await runBin(['reader', 'off'], env);
  assert.equal(r.status, 0);
  assert.equal(readerState(env), null);
  assert.equal(JSON.parse((await runBin(['status', '--json'], env)).stdout).reader, 'off');
  r = await runBin(['reader', 'on'], env);
  assert.equal(r.status, 0);
  assert.equal(readerState(env), 'ours');
  assert.equal(JSON.parse((await runBin(['status', '--json'], env)).stdout).reader, 'ours');
  await runBin(['pause'], env);
  assert.equal(readerState(env), null, 'paused: out');
  await runBin(['resume'], env);
  assert.equal(readerState(env), 'ours', 'resumed: back');
  await runBin(['reader', 'off'], env);
  await runBin(['pause'], env);
  await runBin(['resume'], env);
  assert.equal(readerState(env), null, 'resume keeps it off when switched off');
  await runBin(['reader', 'on'], env);
  // The guard verb, as Claude Code runs it.
  const cwd = path.join(home, 'p');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'a.js'), 'x\n');
  const transcript_path = record(home, [asked]);
  r = await runBin(['guard'], env, JSON.stringify({ tool_name: 'Write', cwd, transcript_path, tool_input: { file_path: 'a.js' } }));
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');
  await runBin(['uninstall'], { ...env, SAMLIFY_CLAUDE_BIN: '/nonexistent' });
  assert.equal(readerState(env), null, 'uninstall takes ours out');
  fs.writeFileSync(readerFile(env), THEIRS);
  r = await runBin(['reader', 'on'], env);
  assert.equal(r.status, 0, 'no hooks: on waits for setup');
  addHooks({ binPath: '/opt/samlify/bin/samlify-connect.mjs', file: settings });
  r = await runBin(['reader', 'on'], env);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /of your own is left as it is/);
  await runBin(['uninstall'], { ...env, SAMLIFY_CLAUDE_BIN: '/nonexistent' });
  assert.equal(fs.readFileSync(readerFile(env), 'utf8'), THEIRS);
});

test('the agent text is part of the contract: an update that changes it waits for setup', () => {
  assert.match(contractOf(), /^[0-9a-f]{16}$/);
  // The contract hashes the text itself (src/update.mjs), so the published text and this one must match byte for byte.
  assert.ok(fs.readFileSync(new URL('../src/update.mjs', import.meta.url), 'utf8').includes('agent: READER_TEXT'));
});
