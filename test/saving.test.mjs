// The saving line (src/saving.mjs) from seeded SYNTHETIC session files and ledger: nothing claimed before enough
// messages on both sides, with the days measured; the exact numbers from Claude Code's own counts once there are;
// a difference that is not a saving said as it is; and no factor ("2x") anywhere in the package's text.
// node --test --test-concurrency=1 test/saving.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome, writeSession, prompt, answer, ROOT, runBin } from './helpers.mjs';
import { savingOf, noteRecall, MIN_PROMPTS, meterOf } from '../src/saving.mjs';
import { noteSave } from '../src/pace.mjs';

const NOW = Date.now();
const H = 3600_000;
const usage = (n) => ({ input_tokens: n, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 });

// `count` sessions of one message and one answer of `tokens` each; recalled ones are noted in the ledger.
function sessions(env, dir, { count, tokens, recalled, at }) {
  for (let i = 0; i < count; i++) {
    const { session } = writeSession(env, { lines: [prompt(`Question ${i} about the staging database`, at + i), answer('An answer.', at + i + 1, `m-${recalled}-${i}-${at}`, usage(tokens))] });
    if (recalled) noteRecall({ session, passages: 2, now: at + i, dir });
  }
}

test('before enough messages on both sides: nothing claimed, and the days measured are said', () => {
  const { env } = tempHome();
  const dir = env.SAMLIFY_CONNECT_HOME;
  sessions(env, dir, { count: 5, tokens: 1000, recalled: true, at: NOW - 2 * 24 * H });
  sessions(env, dir, { count: 30, tokens: 1500, recalled: false, at: NOW - 1 * 24 * H });
  const r = savingOf({ env, now: NOW, dir, pairedAt: NOW - 2 * 24 * H - H });
  assert.equal(r.measured, false);
  assert.match(r.lines[0], /^Den här veckan: inget sparande mätt ännu, 5 meddelanden med Samlify och 30 utan; det behövs minst 20 av varje \(2 av 7 dagar mätta\)\.$/);
  assert.match(r.lines[1], /^This week: no saving measured yet, 5 messages with Samlify and 30 without; it takes at least 20 of each \(2 of 7 days measured\)\.$/);
});

test('with enough: saved = (tokens a message without - with) x messages with, as a share of the week\'s use', () => {
  const { env } = tempHome();
  const dir = env.SAMLIFY_CONNECT_HOME;
  sessions(env, dir, { count: MIN_PROMPTS, tokens: 1000, recalled: true, at: NOW - 3 * 24 * H });
  sessions(env, dir, { count: MIN_PROMPTS, tokens: 1500, recalled: false, at: NOW - 2 * 24 * H });
  const r = savingOf({ env, now: NOW, dir, pairedAt: NOW - 8 * 24 * H });
  // (1500 - 1000) x 20 = 10000 saved; the week used 20000 + 30000 = 50000; 10000 / 60000 = 16.7 %.
  assert.equal(r.saved, 10000);
  assert.equal(Math.round(r.percent), 17);
  assert.equal(r.lines[1], 'This week: 10,000 tokens saved, about 17 % of your Claude Code use (2 of 7 days measured).');
  assert.match(r.lines[0], /^Den här veckan: 10\s000 tokens sparade, ungefär 17 % av din användning i Claude Code \(2 av 7 dagar mätta\)\.$/);
});

test('a difference that is not a saving is said as it is', () => {
  const { env } = tempHome();
  const dir = env.SAMLIFY_CONNECT_HOME;
  sessions(env, dir, { count: MIN_PROMPTS, tokens: 2000, recalled: true, at: NOW - 3 * 24 * H });
  sessions(env, dir, { count: MIN_PROMPTS, tokens: 1500, recalled: false, at: NOW - 2 * 24 * H });
  const r = savingOf({ env, now: NOW, dir, pairedAt: NOW - 8 * 24 * H });
  assert.equal(r.saved, 0);
  assert.equal(r.lines[1], 'This week: no saving, 2,000 tokens a message with Samlify and 1,500 without (2 of 7 days measured).');
});

test('the saving command prints the two lines; no factor such as 2x is printed anywhere', async () => {
  const { env } = tempHome();
  // The stub says 2.1.334, a known good version, so no update-check line follows (src/guard.mjs).
  const r = await runBin(['saving'], { ...env, SAMLIFY_CLAUDE_BIN: path.join(ROOT, 'test', 'stub-claude.mjs') });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'Den här veckan: inget sparat ännu. Det syns när en lång chatt har gått genom Samlify.\nThis week: nothing saved yet. It shows once a long chat has run through Samlify.\n');
  const all = ['bin', 'src'].flatMap((d) => fs.readdirSync(path.join(ROOT, d)).map((f) => fs.readFileSync(path.join(ROOT, d, f), 'utf8'))).join('\n') + fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.doesNotMatch(all, /\b\d+(\.\d+)?\s?[x×]\b(?! ?\d)/i);
});

// ---------- the meter (meterOf): would have used, used, from SYNTHETIC records and the save ledger ----------
const u = (input, cacheRead, cacheWrite, output, ttl5m = false) => ({ input_tokens: input, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite, output_tokens: output, cache_creation: ttl5m ? { ephemeral_5m_input_tokens: cacheWrite, ephemeral_1h_input_tokens: 0 } : { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: cacheWrite } });

// A saved session A -> B, a plain session C run through samlify, B's sub-agent, and a session U that did not run
// through samlify. `gap`: minutes between A's last answer and B's first; `ttl5m`: A's cache was written for 5 minutes.
function week({ gap = 1, ttl5m = false } = {}) {
  const { env } = tempHome();
  const dir = env.SAMLIFY_CONNECT_HOME;
  const t = NOW - 3 * H;
  const M = 60_000;
  const A = writeSession(env, { lines: [prompt('Start the work on the importer', t), answer('Started.', t + M, 'a1', u(10, 190000, 10000, 100, ttl5m))] }).session;
  const B = writeSession(env, { lines: [
    prompt('Go on with the importer', t + (1 + gap) * M), answer('Going on.', t + (1 + gap) * M + 1, 'b0', u(10, 20000, 30000, 200)),
    prompt('And the tests', t + (2 + gap) * M), answer('Tested.', t + (2 + gap) * M + 1, 'b1', u(10, 50000, 2000, 300)),
    // One answer on two lines, as Claude Code writes it: counted once.
    answer('Done', t + (3 + gap) * M, 'b2', u(10, 52000, 1000, 100)), answer('Done.', t + (3 + gap) * M + 1, 'b2', u(10, 52000, 1000, 100)),
  ] });
  const sub = path.join(path.dirname(B.file), B.session, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'agent-1.jsonl'), JSON.stringify({ ...answer('found', t + (2 + gap) * M, 's1', u(100, 0, 0, 10)), isSidechain: true, sessionId: B.session }) + '\n');
  const C = writeSession(env, { lines: [prompt('A short question', t), answer('A short answer.', t + 1, 'c1', u(1000, 0, 0, 0))] }).session;
  writeSession(env, { lines: [prompt('Not through samlify', t), answer('Plain claude.', t + 1, 'u1', u(99999, 0, 0, 0))] });
  noteSave({ kind: 'save', id: 'r1', from: A }, dir);
  noteSave({ kind: 'start', id: 'r1', to: B.session }, dir);
  noteSave({ kind: 'session', session: C }, dir);
  return { env, dir };
}

test('meter: nothing saved yet until a save is measured', () => {
  const { env } = tempHome();
  noteSave({ kind: 'session', session: 'not-a-record' }, env.SAMLIFY_CONNECT_HOME);
  const m = meterOf({ env, now: NOW });
  assert.equal(m.measured, 0);
  assert.equal(m.lines[1], 'This week: nothing saved yet. It shows once a long chat has run through Samlify.');
});

test('meter: would have used and used, weighted by price, only for sessions through samlify', () => {
  const m = meterOf({ env: week().env, now: NOW });
  // Weights: fresh input 1, cache write 1.25, cache read 0.1, output 5.
  // Used: A 10 + 12500 + 19000 + 500 = 32010; B 40510 + 9010 + 6960; sub-agent 150; C 1000. U is not counted.
  assert.equal(m.used, 32010 + 40510 + 9010 + 6960 + 150 + 1000);
  // The save dropped 200010 - 50010 = 150000 tokens (contexts: input + cache read + cache write). Without it B's first
  // answer reads 200000 from the cache (10 + 0.1 x 200000 + 1000 = 21010), and the later ones span 150000 more cache
  // reads (24010, 21960).
  assert.equal(m.would, 32010 + 21010 + 24010 + 21960 + 150 + 1000);
  assert.equal(m.lines[1], 'This week: would have used 100,140 tokens, used 89,640. Your plan went 1.1 times as far.');
  assert.match(m.lines[0], /^Den här veckan: hade använt 100\s140 tokens, använde 89\s640\. Din plan räckte 1,1 gånger längre\./);
  assert.doesNotMatch(m.lines.join(' '), /save|omstart|cache|weigh|vikt/i, 'the line never says how');
});

test('meter: an old cache that had expired by the save would have been written again in full', () => {
  // A's cache lived 5 minutes and B started 10 minutes later: B's first answer would have written 200000 tokens.
  const m = meterOf({ env: week({ gap: 10, ttl5m: true }).env, now: NOW });
  assert.equal(m.would, 32010 + (10 + 200000 * 1.25 + 1000) + 24010 + 21960 + 150 + 1000);
});
