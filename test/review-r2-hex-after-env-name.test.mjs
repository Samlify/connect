// Review round 2 of cloud/fix2-sec-connect-term, finding B1: a 40 or 64 hex secret after a setting's name with a space
// (not = or :) leaves the computer as typed, because HEX_SETTING's \bsecret does not match after the _ in SESSION_SECRET,
// and a --body flag is not a setting. Round 0's redact removed all of these. A commit hash in prose must still stay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../src/redact.mjs';

test('review r2: a hex secret after SESSION_SECRET, GITHUB_TOKEN or --body with a space is removed; a commit in prose stays', () => {
  const hex40 = 'ab12'.repeat(10), hex64 = 'a1'.repeat(32);
  for (const s of [`SESSION_SECRET ${hex64}`, `here is GITHUB_TOKEN ${hex40}`, `gh secret set SESSION_SECRET --body ${hex64}`, `API_KEY "${hex40}"`]) {
    const out = redact(s);
    assert.ok(!out.includes('ab12ab12') && !out.includes('a1a1a1a1'), `the secret left as typed: ${out}`);
  }
  assert.equal(redact(`the fix is in commit ${hex40}`), `the fix is in commit ${hex40}`);
});
