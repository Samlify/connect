import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runStart, markWelcome, WELCOME_LINE } from '../src/hook.mjs';

const envOf = () => ({ SAMLIFY_CONNECT_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'welcome-')), XDG_CONFIG_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'welcome-x-')) });
const start = (env, source = 'startup') => { let out = ''; runStart({ input: JSON.stringify({ source, session_id: 'abc' }), write: (s) => { out += s; }, env, ledger: () => {} }); return out; };

test('the first session after setup shows one line, once', () => {
  const env = envOf();
  assert.equal(start(env), '');
  markWelcome(env);
  assert.equal(JSON.parse(start(env)).systemMessage, WELCOME_LINE);
  assert.equal(start(env), '');
});

test('a resumed session does not take the line', () => {
  const env = envOf();
  markWelcome(env);
  assert.equal(start(env, 'resume'), '');
  assert.equal(JSON.parse(start(env)).systemMessage, WELCOME_LINE);
});

test('the saving line: once a day, only for a measured gain of at least 1.1x, never on top of the welcome', async () => {
  const { meterFile } = await import('../src/hook.mjs');
  const env = envOf();
  fs.mkdirSync(path.dirname(meterFile(env)), { recursive: true });
  fs.writeFileSync(meterFile(env), JSON.stringify({ times: 1.05, measured: 3, at: Date.now() }));
  assert.equal(start(env), '', 'too small to claim');
  fs.writeFileSync(meterFile(env), JSON.stringify({ times: 2.13, measured: 0, at: Date.now() }));
  assert.equal(start(env), '', 'nothing measured');
  fs.writeFileSync(meterFile(env), JSON.stringify({ times: 2.13, measured: 2, at: Date.now() }));
  markWelcome(env);
  assert.equal(JSON.parse(start(env)).systemMessage, WELCOME_LINE);
  assert.equal(JSON.parse(start(env)).systemMessage, 'Samlify this week: your Claude plan went 2.1 times as far.');
  assert.equal(start(env), '', 'once a day');
  assert.equal(start(envOf()), '');
});
