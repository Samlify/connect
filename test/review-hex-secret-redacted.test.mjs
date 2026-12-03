// Review round 1 of cloud/sec-connect-term, finding B1: the round 1 fix for N7 keeps every run of exactly 40 or 64
// lowercase hex characters, so a hex secret written as a setting (SESSION_SECRET=..., GITHUB_TOKEN=...) now leaves
// the computer as typed. Round 0's redaction removed it. A commit hash in ordinary text must still survive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../src/redact.mjs';

const HEX64 = 'a1'.repeat(32);
const HEX40 = 'ab12'.repeat(10);

test('a hex secret given as a setting is removed; a commit hash in a sentence is kept', () => {
  for (const s of [`SESSION_SECRET=${HEX64}`, `export GITHUB_TOKEN=${HEX40}`, `WEBHOOK_SECRET: ${HEX40}`, `token ${HEX64}`]) {
    assert.ok(!redact(s).includes(HEX40.slice(0, 20)) && !redact(s).includes(HEX64.slice(0, 20)), `the secret left as typed: ${redact(s)}`);
  }
  assert.ok(redact(`the fix is in commit ${HEX40}`).includes(HEX40), 'a commit hash in a sentence is ordinary text');
});
