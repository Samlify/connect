// Review round 3 of cloud/fix3-sec-connect-term, B1: the N1 fix keeps a value after a token or *_key name when it
// "reads as a word", but WORD_VALUE holds the i flag, so a random mixed-case letters-only secret of 4 to 20
// characters is kept too. FIXES.md says "every value with a digit, a capital or a symbol still goes".
import test from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../src/redact.mjs';

test('review r3: a mixed-case secret after a token or *_key name is removed; schema text stays', () => {
  for (const s of ['GITHUB_TOKEN=xKqPzRmTnWvBsLdFhJ', 'SLACK_TOKEN: AbCdEfGhIjKlMnOp', 'MAPS_KEY=QwErTyUiOpAsDfGh',
    'refresh_token=AbCdEfGhIjKlMnOp', 'bot_token=AbCdEfGh_IjKl', 'id_token: QWERTYUIOPASDFGH', 'PRIVATE_KEY=AbCdEfGhIjKlMnOpQr']) {
    assert.ok(redact(s).endsWith('[removed]'), `the secret left as typed: ${redact(s)}`);
  }
  for (const s of ['primary_key: user_id', 'sort_key=created_at', 'token: string', 'max_token=4096']) assert.equal(redact(s), s);
});
