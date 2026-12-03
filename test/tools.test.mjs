// The MCP server over stdio, with the library on this computer (seedLibrary) and the FAKE server (test/helpers.mjs):
// Phase A lists recall only; recall answers with date and source and sends nothing; a plan Samlify said is not active
// turns it into the one plain line, as does a computer it said was removed; a server's own error body is never passed
// on. node --test --test-concurrency=1 test/tools.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, pairedHome, tempHome, mcpClient, seedLibrary } from './helpers.mjs';
import { PLAN_LINE, NOTHING } from '../src/tools.mjs';
import { noteAccess } from '../src/usage.mjs';
import { localDay } from '../src/history.mjs';

const SEEDED = Date.now() - 2 * 86_400_000;
let srv, home;
before(async () => { srv = await startServer(); home = await pairedHome(srv); seedLibrary(home.env, SEEDED); });
after(async () => { await srv.close(); });

test('the tool list is recall alone: Phase B (run, save) is not shipped', async () => {
  const c = mcpClient(home.env);
  const init = await c.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
  assert.equal(init.result.serverInfo.name, 'samlify');
  const list = await c.request('tools/list', {});
  assert.deepEqual(list.result.tools.map((t) => t.name), ['recall']);
  assert.doesNotMatch(JSON.stringify(list.result), /"name":"(run|save)"|\bscripts?\b/i);
  await c.close();
});

test('recall returns the exact passage with its date and source, and says so when nothing answers', async () => {
  srv.mode = 'ok';
  const c = mcpClient(home.env);
  const r = await c.call('recall', { query: 'which region does the staging database move to?' });
  assert.equal(r.isError, false);
  assert.ok(r.content[0].text.startsWith(`[1] ${localDay(SEEDED)} | nordvik-api · Claude Code · you\nDecision: the staging database`), r.content[0].text);
  const none = await c.call('recall', { query: 'logo colours' });
  assert.equal(none.content[0].text, NOTHING);
  const empty = await c.call('recall', { query: '   ' });
  assert.equal(empty.isError, true);
  await c.close();
});

// 3 December 2026: the question never leaves the computer, so the redaction of what is sent (review round 0 finding B1,
// round 1 note N1) is replaced by the stronger rule: nothing at all is sent, whatever the question holds or its length.
test('the recall question never leaves the computer: no call is made, with a key in it or at 2,000 characters', async () => {
  srv.mode = 'ok';
  const c = mcpClient(home.env);
  const key = 'ghp_' + 'Z9y8X7w6V5u4T3s2R1q0P9o8';
  const at = srv.calls.length;
  assert.match((await c.call('recall', { query: `staging database token ${key} refused` })).content[0].text, /eu-north-1/);
  const query = ('pwd=abcd '.repeat(3) + 'staging database moves Friday '.repeat(70)).slice(0, 2000);
  assert.equal(query.length, 2000);
  assert.match((await c.call('recall', { query })).content[0].text, /eu-north-1/);
  assert.equal((await c.call('recall', { query: key })).content[0].text, NOTHING);
  assert.deepEqual(srv.calls.slice(at), [], 'nothing was sent');
  await c.close();
});

test('a plan Samlify said is not active: every call is the one plain line', async () => {
  noteAccess('plan', { dir: home.env.SAMLIFY_CONNECT_HOME });
  const c = mcpClient(home.env);
  const r = await c.call('recall', { query: 'which region does the staging database move to?' });
  assert.deepEqual([r.isError, r.content[0].text], [true, PLAN_LINE]);
  assert.equal(PLAN_LINE, 'Din Samlify-plan är inte aktiv / Your Samlify plan is not active: samlify.com/konto');
  await c.close();
  noteAccess('ok', { dir: home.env.SAMLIFY_CONNECT_HOME });
});

test('a removed computer and no device each say one short sentence; a server error changes nothing, and none of its body shows', async () => {
  const c = mcpClient(home.env);
  // The removal reaches the computer with its next call to Samlify (here the active ping), and the tool says it.
  srv.mode = 'revoked';
  const { runBin } = await import('./helpers.mjs');
  await runBin(['ping'], home.env);
  assert.match((await c.call('recall', { query: 'staging database region' })).content[0].text, /removed from your account/);
  noteAccess('ok', { dir: home.env.SAMLIFY_CONNECT_HOME });
  srv.mode = 'error';
  const e = await c.call('recall', { query: 'staging database region' });
  assert.match(e.content[0].text, /eu-north-1/, 'recall is on this computer');
  assert.doesNotMatch(e.content[0].text, /Traceback|ranking/);
  srv.mode = 'ok';
  await c.close();
  const bare = mcpClient(tempHome().env);
  assert.match((await bare.call('recall', { query: 'staging database region' })).content[0].text, /not connected: samlify.com\/account\/connect/);
  await bare.close();
});

test('an engine address that is not https is refused (only this computer itself may use http)', async () => {
  const { assertSecureAddress } = await import('../src/engine.mjs');
  assert.throws(() => assertSecureAddress('http://samlify.com'));
  assert.throws(() => assertSecureAddress('http://127.0.0.1.evil.example'));
  assert.doesNotThrow(() => assertSecureAddress('http://127.0.0.1:8787'));
  assert.doesNotThrow(() => assertSecureAddress('https://samlify.com'));
});
