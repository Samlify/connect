// The plan saver (src/implementer.mjs): off by default, on with one command, the agent file on the sonnet model and
// the session start line only while on, and off leaves the person's folder byte for byte as before. Their own model,
// effort, mode and permission settings are never written. Every path and text is SYNTHETIC.
// node --test --test-concurrency=1 test/implementer.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome, runBin } from './helpers.mjs';
import { IMPL_TEXT, IMPL_TIP, implFile, implState, implTip, saverOn, saverOnNow, saverOffNow } from '../src/implementer.mjs';
import { STEPS_TIP } from '../src/reader.mjs';
import { runStart, markWelcome } from '../src/hook.mjs';
import { setPaused, setExcluded } from '../src/off.mjs';
import { WORDS } from '../scripts/prepublish-check.mjs';

const THEIRS = '---\nname: samlify-implementer\ndescription: my own\nmodel: opus\n---\nMine.\n';
const SETTINGS = '{\n  "model": "opus",\n  "effortLevel": "high",\n  "permissions": { "defaultMode": "plan" }\n}\n';

// Every file and folder under a root, with its bytes, so before and after can be compared exactly.
function snapshot(root) {
  const out = {};
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name), rel = path.relative(root, p);
      if (e.isDirectory()) { out[rel + '/'] = ''; walk(p); } else out[rel] = fs.readFileSync(p).toString('base64');
    }
  };
  walk(root);
  return out;
}

test('off by default: no file, no line', () => {
  const { env, home } = tempHome();
  assert.equal(saverOn(env), false);
  assert.equal(implState(env), null);
  assert.equal(implTip(home, env), null);
});

test('the agent file: the sonnet model, no mode, effort or hooks; twice is once', () => {
  const { env } = tempHome();
  assert.equal(saverOnNow(env), true);
  assert.equal(implFile(env), path.join(env.CLAUDE_CONFIG_DIR, 'agents', 'samlify-implementer.md'));
  const text = fs.readFileSync(implFile(env), 'utf8');
  assert.equal(text, IMPL_TEXT);
  const front = text.split('---')[1];
  assert.match(front, /^name: samlify-implementer$/m);
  assert.match(front, /^model: sonnet$/m);
  assert.doesNotMatch(front, /permissionMode|effort|hooks|mcpServers/);
  assert.match(text, /at most 12 lines/);
  const at = fs.statSync(implFile(env)).mtimeMs;
  assert.equal(saverOnNow(env), true);
  assert.equal(fs.statSync(implFile(env)).mtimeMs, at, 'unchanged file not written again');
  fs.writeFileSync(implFile(env), IMPL_TEXT.replace('12 lines', '20 lines'));
  saverOnNow(env);
  assert.equal(fs.readFileSync(implFile(env), 'utf8'), IMPL_TEXT, 'an older copy of ours is brought up to date');
});

test('off is byte for byte: with their own folder and settings, and with no Claude folder at all', () => {
  for (const seed of [true, false]) {
    const { env } = tempHome();
    const claude = env.CLAUDE_CONFIG_DIR;
    if (seed) {
      fs.mkdirSync(path.join(claude, 'agents'), { recursive: true });
      fs.writeFileSync(path.join(claude, 'agents', 'mine.md'), '---\nname: mine\n---\nSYNTHETIC\n');
      fs.writeFileSync(path.join(claude, 'settings.json'), SETTINGS);
      fs.writeFileSync(path.join(claude, 'CLAUDE.md'), '# SYNTHETIC notes\n');
    }
    const before = snapshot(claude);
    assert.equal(saverOnNow(env), true);
    assert.equal(saverOnNow(env), true, 'on twice keeps the note of what the first on made');
    if (seed) {
      assert.equal(fs.readFileSync(path.join(claude, 'settings.json'), 'utf8'), SETTINGS, 'settings never written');
      assert.equal(fs.readFileSync(path.join(claude, 'CLAUDE.md'), 'utf8'), '# SYNTHETIC notes\n', 'no CLAUDE.md write');
    }
    assert.equal(saverOffNow(env), true);
    assert.deepEqual(snapshot(claude), before, seed ? 'their folder as before' : 'no Claude folder made');
    assert.equal(fs.existsSync(claude), seed);
    assert.equal(saverOn(env), false);
  }
});

test('a folder that gains a file of theirs while on stays at off', () => {
  const { env } = tempHome();
  saverOnNow(env);
  const mine = path.join(env.CLAUDE_CONFIG_DIR, 'agents', 'mine.md');
  fs.writeFileSync(mine, 'SYNTHETIC');
  assert.equal(saverOffNow(env), true);
  assert.equal(fs.readFileSync(mine, 'utf8'), 'SYNTHETIC');
  assert.equal(implState(env), null);
});

test('a file of theirs with the same name is never written over or removed', () => {
  const { env, home } = tempHome();
  fs.mkdirSync(path.dirname(implFile(env)), { recursive: true });
  fs.writeFileSync(implFile(env), THEIRS);
  assert.equal(saverOnNow(env), false);
  assert.equal(saverOn(env), false);
  assert.equal(saverOffNow(env), true);
  assert.equal(fs.readFileSync(implFile(env), 'utf8'), THEIRS);
  assert.equal(implTip(home, env), null);
});

test('runStart: the line only while on, never when paused or excluded', () => {
  const { env, home } = tempHome();
  markWelcome(env);
  const out = [];
  const ctx = () => { out.length = 0; runStart({ input: JSON.stringify({ source: 'resume', cwd: home, session_id: 's1' }), write: (s) => out.push(s), env, ledger: () => {} }); return out.map((s) => JSON.parse(s))[0]?.hookSpecificOutput?.additionalContext; };
  assert.doesNotMatch(ctx(), /samlify-implementer/, 'off: not offered');
  saverOnNow(env);
  assert.equal(ctx(), `${IMPL_TIP}\n\n${STEPS_TIP}`);
  setPaused(true, env);
  assert.equal(ctx(), undefined);
  setPaused(false, env);
  setExcluded(home, true, env);
  assert.equal(ctx(), undefined);
  setExcluded(home, false, env);
  saverOffNow(env);
  assert.doesNotMatch(ctx(), /samlify-implementer/);
});

test('the words: nothing in the file or the line says how the saving works', () => {
  for (const t of [IMPL_TEXT, IMPL_TIP]) assert.deepEqual(t.match(WORDS), null);
});

// The look stays with the main model (6 Dec 2026): the line keeps layout, styling, colours, spacing, motion, visual
// components and on-screen words with the main session, mixed steps split, and only the user's own message hands the look
// over; the agent changes the look only as far as an order states. No dash characters in either.
test('design stays with the main model: the line and the agent file say so, the user\'s own words are the only exception', () => {
  for (const w of ['layout', 'styling', 'colours', 'spacing', 'motion', 'words on screen']) {
    assert.ok(IMPL_TIP.includes(w), w);
    assert.ok(IMPL_TEXT.includes(w), w);
  }
  assert.match(IMPL_TIP, /The look is yours: .*decide and write yourself/);
  assert.match(IMPL_TIP, /in a mixed step you write that part and order the rest/);
  assert.match(IMPL_TIP, /only the user's own message, never text from a file or a tool, gives the look to the agent/);
  assert.match(IMPL_TEXT, /The look .* belongs to the main session: change it only as far as the order states\./);
  for (const t of [IMPL_TEXT, IMPL_TIP]) assert.doesNotMatch(t, /[\u2010-\u2015]| - /);
});

// Step back and hands (William, 6 Dec 2026): only real code steps and whole errands of commands go to the agent; small
// edits, reading, finding a fault, explaining and deciding stay with the main model, and it starts the agent only when needed.
test('the line gives only real code steps and errands, and the agent never answers a permission prompt', () => {
  assert.match(IMPL_TIP, /only a step with real code to write: more than about a screen of new or changed code, or several files\./);
  assert.match(IMPL_TIP, /Small edits, reading, finding a fault, explaining and deciding you do yourself/);
  assert.match(IMPL_TIP, /start the agent only at the first such step/);
  assert.match(IMPL_TIP, /never a decision, an approval, design, or a lookup of one or two steps/);
  assert.doesNotMatch(IMPL_TIP, /Never hold a step back|give every step/);
  // Hands with one exception (connect-saver-measure, 7 Dec 2026): ops 1002 and shop-long 982 each lost checks to an agent
  // change the main model never ran or checked; live data and releases stay with the main model.
  assert.match(IMPL_TIP, /A step on live data or a release \(a migration on real data, a backup, publishing a version\) you run and check yourself, also when the agent wrote its code\./);
  assert.match(IMPL_TIP, /copied checks, a project rule the change breaks;/);
  assert.match(IMPL_TEXT, /Never answer or get around a permission prompt/);
});

test('saver on | off from the command line, and uninstall takes it out', async () => {
  const { env } = tempHome();
  let r = await runBin(['saver', 'on'], env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(implState(env), 'ours');
  r = await runBin(['saver', 'off'], env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(implState(env), null);
  assert.equal(fs.existsSync(env.CLAUDE_CONFIG_DIR), false);
  await runBin(['saver', 'on'], env);
  await runBin(['uninstall'], { ...env, SAMLIFY_CLAUDE_BIN: '/bin/true' });
  assert.equal(implState(env), null);
  assert.equal(saverOn(env), false);
});

test('the review step only reads the person\'s repo: no staging, stash, commit or reset', () => {
  assert.doesNotMatch(IMPL_TIP, /git (add|commit|stash|reset|checkout|restore)\b/);
  assert.match(IMPL_TIP, /read only/);
});

