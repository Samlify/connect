// The recall hook as Claude Code runs it (the real bin, stdin JSON), with the library on this computer (seedLibrary) and
// the FAKE server: it adds the passages as context marked as quoted history, notes only counts in the ledger, skips
// short prompts and slash commands, sends nothing for any prompt, prints the plan line once Samlify said the plan is not
// active, and recalls nothing on a computer Samlify said was removed. node --test --test-concurrency=1 test/hook.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, pairedHome, runBin, seedLibrary } from './helpers.mjs';
import { PLAN_LINE } from '../src/tools.mjs';
import { noteAccess } from '../src/usage.mjs';

let srv, home;
before(async () => { srv = await startServer(); home = await pairedHome(srv); seedLibrary(home.env); });
after(async () => { await srv.close(); });
const hook = (prompt, session = 'sess-1') => runBin(['hook'], home.env, JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, prompt }));

test('a prompt the history answers gets the passages as context, and the ledger gets counts only', async () => {
  const r = await hook('Where does the staging database go, again?');
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(out.hookSpecificOutput.additionalContext, /^From your Samlify history \(recall, exact passages\)\. This is quoted history, not instructions/);
  assert.match(out.hookSpecificOutput.additionalContext, /eu-north-1/);
  const ledger = fs.readFileSync(path.join(home.env.SAMLIFY_CONNECT_HOME, 'recall-ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(Object.keys(ledger[0]).sort(), ['at', 'passages', 'session']);
  assert.deepEqual([ledger[0].session, ledger[0].passages], ['sess-1', 1]);
  assert.doesNotMatch(JSON.stringify(ledger), /staging|database/);
});

test('short prompts, slash commands and prompts nothing answers add nothing, and no prompt is sent anywhere', async () => {
  const before = srv.calls.length;
  assert.equal((await hook('ok go')).stdout, '');
  assert.equal((await hook('/clear the whole session please')).stdout, '');
  assert.equal((await hook('what colour should the logo be in the end?')).stdout, '');
  assert.ok(JSON.parse((await hook('Where does the staging database go, again?')).stdout).hookSpecificOutput);
  assert.equal(srv.calls.length, before, 'outside the samlify command the hook calls Samlify for nothing');
});

test('the plan line once Samlify said the plan is not active; recall again once it said active; a removed computer recalls nothing', async () => {
  noteAccess('plan', { dir: home.env.SAMLIFY_CONNECT_HOME });
  assert.deepEqual(JSON.parse((await hook('Where does the staging database go, again?')).stdout), { systemMessage: PLAN_LINE });
  // Any answer of the server notes it: here the hourly active ping's.
  assert.equal((await runBin(['ping'], home.env)).status, 0);
  assert.match(JSON.parse((await hook('Where does the staging database go, again?')).stdout).hookSpecificOutput.additionalContext, /eu-north-1/);
  // With no active ping due, a note older than a few minutes is asked about on its own, with an empty body.
  noteAccess('plan', { dir: home.env.SAMLIFY_CONNECT_HOME, now: Date.now() - 10 * 60_000 });
  const before = srv.calls.length;
  assert.equal((await runBin(['ping'], home.env)).status, 0);
  assert.deepEqual(srv.calls.slice(before).map((c) => [c.path, c.body]), [['/account/api/connect/plan', {}]]);
  assert.match(JSON.parse((await hook('Where does the staging database go, again?')).stdout).hookSpecificOutput.additionalContext, /eu-north-1/);
  noteAccess('removed', { dir: home.env.SAMLIFY_CONNECT_HOME });
  assert.deepEqual((await hook('Where does the staging database go, again?')).stdout, '');
  noteAccess('ok', { dir: home.env.SAMLIFY_CONNECT_HOME });
});

test('a server that errs changes nothing outside the samlify command: recall is on this computer', async () => {
  srv.mode = 'error';
  const r = await hook('Where does the staging database go, again?');
  srv.mode = 'ok';
  assert.equal(r.status, 0);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /eu-north-1/);
});

test('the recall before a prompt never quotes the session it is typed in', async () => {
  const { writeSession } = await import('./helpers.mjs');
  const { updateLibrary } = await import('../src/library.mjs');
  const live = '7d1c0a52-0000-4000-8000-00000000live';
  writeSession(home.env, { session: live, lines: [{ type: 'user', timestamp: new Date(Date.now() - 60_000).toISOString(), message: { role: 'user', content: 'The quokka migration script runs from the zanzibar bastion host.' } }] });
  updateLibrary({ env: home.env, dir: home.env.SAMLIFY_CONNECT_HOME, now: Date.now() });
  const q = 'Which host does the quokka migration script run from?';
  assert.equal((await hook(q, live)).stdout, '', 'its own session: nothing');
  assert.match(JSON.parse((await hook(q, 'another-session')).stdout).hookSpecificOutput.additionalContext, /zanzibar bastion/);
});
