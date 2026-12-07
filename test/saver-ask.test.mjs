// The plan saver question (src/implementer.mjs, src/hook.mjs, bin setup): asked once, only of a person on Opus, an
// answered no is kept, a Sonnet user and an unknown model are never asked, no terminal means off with one line, and
// `saver off` takes out exactly what `saver on` wrote. Every path and text is SYNTHETIC.
// node --test --test-concurrency=1 test/saver-ask.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome, runBin, startServer, writeSession, prompt, CODE } from './helpers.mjs';
import { IMPL_TIP, SAVER_ASK, SAVER_LINE, SAVER_ON, SAVER_OFF, saverOn, saverChoice, noteChoice, mainModel, offerSaver, saverOnNow } from '../src/implementer.mjs';
import { runStart, OFFLINE_LINE, BACK_LINE } from '../src/hook.mjs';
import { wordFindings } from '../scripts/prepublish-check.mjs';

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.close(); });

// A home whose only model source is the one given; ANTHROPIC_MODEL is always set so the shell's never leaks in.
function home({ settings, envModel = '', said } = {}) {
  const t = tempHome();
  t.env.ANTHROPIC_MODEL = envModel;
  if (settings !== undefined) {
    fs.mkdirSync(t.env.CLAUDE_CONFIG_DIR, { recursive: true });
    fs.writeFileSync(path.join(t.env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({ model: settings }));
  }
  if (said) writeSession(t.env, { lines: [prompt('Fix the login check.', Date.now() - 60_000), { type: 'assistant', message: { role: 'assistant', model: said, content: [{ type: 'text', text: 'Done.' }] } }] });
  return t;
}
// What one session start shows the person, or null.
function shown(env, model) {
  const out = [];
  runStart({ input: JSON.stringify({ source: 'startup', cwd: '/tmp', session_id: 's1', model }), write: (s) => out.push(s), env, ledger: () => {} });
  return out.map((s) => JSON.parse(s).systemMessage).find(Boolean) ?? null;
}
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

test('asked once: an Opus user sees the line at one session start, then never again, and the saver stays off', () => {
  const { env } = home({ settings: 'opus' });
  assert.equal(shown(env), SAVER_LINE);
  assert.equal(saverChoice(env), false);
  assert.equal(saverOn(env), false);
  for (let i = 0; i < 3; i++) assert.equal(shown(env), null);
});

test('an answered no is kept: no line, nothing turned on', () => {
  const { env } = home({ settings: 'opus-model' });
  assert.equal(noteChoice(false, env), true);
  assert.equal(shown(env), null);
  assert.equal(offerSaver(env), false);
  assert.equal(saverOn(env), false);
  assert.equal((fs.statSync(path.join(env.SAMLIFY_CONNECT_HOME, 'saver.json')).mode & 0o777).toString(8), '600');
});

test('never asked of a Sonnet or Haiku user, whichever place names the model', () => {
  const cases = [[home({ settings: 'sonnet' })], [home({ envModel: 'sonnet-model' })], [home({ said: 'haiku-model' })],
    [home({ settings: 'sonnet', said: 'opus-model' })], [home({ settings: 'opus' }), { id: 'sonnet-model' }]];
  for (const [t, said] of cases) {
    assert.equal(shown(t.env, said), null);
    assert.equal(saverChoice(t.env), null, 'nothing noted');
  }
});

test('an unknown model is never asked: none named, opusplan, default, a broken settings file', () => {
  const broken = home();
  fs.mkdirSync(broken.env.CLAUDE_CONFIG_DIR, { recursive: true });
  fs.writeFileSync(path.join(broken.env.CLAUDE_CONFIG_DIR, 'settings.json'), '{ "model": ');
  for (const t of [home(), home({ settings: 'opusplan' }), home({ settings: 'default' }), home({ envModel: 'opusplan' }), broken]) {
    assert.equal(mainModel(t.env), null);
    assert.equal(shown(t.env), null);
    assert.equal(saverChoice(t.env), null);
  }
});

test('a named but unknown model decides: opusplan or default in settings is not asked, even after an answer on Opus', () => {
  for (const t of [home({ settings: 'opusplan', said: 'opus-model' }), home({ settings: 'default', said: 'opus-model' }), home({ envModel: 'opusplan', said: 'opus-model' })]) {
    assert.equal(mainModel(t.env), null);
    assert.equal(shown(t.env), null);
  }
});

test('saver off never claims more than it does: the reader may still be on', () => {
  for (const s of SAVER_OFF) assert.doesNotMatch(s, /all the work|allt arbete/);
});

test('Opus found in the newest session when nothing else names it, and the settings are only read', () => {
  const t = home({ said: 'opus-model' });
  assert.equal(mainModel(t.env), 'opus');
  const before = snapshot(t.env.CLAUDE_CONFIG_DIR);
  assert.equal(shown(t.env), SAVER_LINE);
  assert.deepEqual(snapshot(t.env.CLAUDE_CONFIG_DIR), before, 'nothing of theirs written');
});

test('setup without a terminal: the saver stays off, one line says how to turn it on, and it is not asked again', async () => {
  const t = home({ settings: 'opus' });
  const bin = path.join(t.home, 'fake-claude.sh');
  fs.writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const env = { ...t.env, SAMLIFY_CLAUDE_BIN: bin };
  const r = await runBin(['setup', CODE, '--engine', srv.url], env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.split(SAVER_LINE).length - 1, 1, 'the line once');
  assert.ok(r.stdout.indexOf(SAVER_LINE) < r.stdout.indexOf('Open a new terminal window'));
  assert.equal(saverOn(env), false);
  assert.equal(saverChoice(env), false);
  assert.equal(shown(env), null);
});

test('setup for a Sonnet user: no question, no line', async () => {
  const t = home({ settings: 'sonnet' });
  const bin = path.join(t.home, 'fake-claude.sh');
  fs.writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const r = await runBin(['setup', CODE, '--engine', srv.url], { ...t.env, SAMLIFY_CLAUDE_BIN: bin });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes(SAVER_ASK[1]));
  assert.equal(saverChoice(t.env), null);
});

test('saver on and off each say in one line what they do', async () => {
  const { env } = home();
  assert.equal((await runBin(['saver', 'on'], env)).stdout, `${SAVER_ON[0]}\n${SAVER_ON[1]}\n`);
  assert.equal((await runBin(['saver', 'off'], env)).stdout, `${SAVER_OFF[0]}\n${SAVER_OFF[1]}\n`);
});

test('saver off takes out exactly what saver on wrote, byte for byte, with or without their own files there', async () => {
  // The Samlify folder is there as after setup; on makes it only when it is not, and off leaves it.
  const cases = [home(), home({ settings: 'opus' }), home({ settings: 'opus' })];
  for (const t of cases) fs.mkdirSync(t.env.SAMLIFY_CONNECT_HOME, { recursive: true });
  noteChoice(false, cases[2].env);
  fs.mkdirSync(path.join(cases[2].env.CLAUDE_CONFIG_DIR, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(cases[2].env.CLAUDE_CONFIG_DIR, 'agents', 'mine.md'), 'Mine.\n');
  for (const t of cases) {
    const before = snapshot(t.home);
    assert.equal((await runBin(['saver', 'on'], t.env)).status, 0);
    assert.notDeepEqual(snapshot(t.home), before);
    assert.equal((await runBin(['saver', 'off'], t.env)).status, 0);
    assert.deepEqual(snapshot(t.home), before);
  }
  // The same in the module, and an answered yes stays answered through off and on.
  const t = home({ settings: 'opus' });
  fs.mkdirSync(t.env.SAMLIFY_CONNECT_HOME, { recursive: true });
  noteChoice(true, t.env);
  const before = snapshot(t.home);
  saverOnNow(t.env);
  await runBin(['saver', 'off'], t.env);
  assert.deepEqual(snapshot(t.home), before);
});

test('the words: no choice question in the step line, and the new lines say nothing of the method and have no dashes', () => {
  assert.doesNotMatch(IMPL_TIP, /AskUserQuestion|choice question/i);
  for (const s of [...SAVER_ASK, SAVER_LINE, ...SAVER_ON, ...SAVER_OFF, OFFLINE_LINE, BACK_LINE]) {
    assert.deepEqual(wordFindings('line', s), [], s);
    assert.doesNotMatch(s, /tokens?\b|[\u2012-\u2015]| - |Claude|Anthropic/i, s);
  }
});
