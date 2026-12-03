// REVIEW round 0 of cloud/sec-connect-term, finding B1: the page promised "anything that looks like a key or a password
// is removed before anything is sent", but the recall hook sent the typed prompt to samlify.com as it was typed.
// Since 3 December 2026 (client 0.5.0) the hook searches the library on this computer and sends no prompt at all, which
// is stricter than redacting it: this test now fails if any of the prompt, or the key in it, reaches the server.
// node --test --test-concurrency=1 test/review-recall-query-redacted.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, pairedHome, runBin, seedLibrary } from './helpers.mjs';

let srv, home;
before(async () => { srv = await startServer(); home = await pairedHome(srv); seedLibrary(home.env); });
after(async () => { await srv.close(); });

test('the recall question never leaves the computer, key or no key; recall still answers it', async () => {
  const key = 'sk-ant-api03-' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4';
  const before = srv.calls.length;
  const r = await runBin(['hook'], home.env, JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's', prompt: `Why does the staging database refuse ${key} now?` }));
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /eu-north-1/);
  const sent = JSON.stringify(srv.calls.slice(before));
  assert.doesNotMatch(sent, /sk-ant-api03|staging|refuse/, 'the question went to the server');
  assert.equal(srv.calls.length, before);
});
