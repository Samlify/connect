// The closed core runs in a locked box (src/core-box.mjs, 3 December 2026). These tests load code that tries every way
// out (require, process, fetch, import, timers, eval, a constructor of this process, the arguments) into the same box
// and check that each one fails; then they check that the shipped core (src/core.min.js, bin/core.min.js in the
// package) names none of those things, and that it works in the box.
// node --test --test-concurrency=1 test/core-box.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boxOf, core } from '../src/core-box.mjs';
import { ROOT } from './helpers.mjs';

// A core whose `note` runs `body` and returns what it gave, as a string.
const trying = (body) => `var core = { note: () => { ${body} }, continued: () => null };`;
const outcome = (body) => { try { return `gave ${boxOf(trying(body))('note')}`; } catch (e) { return `refused ${e?.name ?? ''}`; } };

test('the box refuses every way out: require, process, fetch, import, timers, eval, Function, a host constructor', async () => {
  for (const body of [
    "return require('node:fs').readFileSync('/etc/passwd', 'utf8');",
    'return process.env.HOME;',
    "return String(fetch('https://example.com'));",
    'return String(setTimeout(() => 0, 1));',
    "return String(Buffer.from('x'));",
    "return eval('1 + 1');",
    "return Function('return 1')();",
    "return this.constructor.constructor('return process')().pid;",
    "return ({}).constructor.constructor('return process')().pid;",
    "return [].map.constructor('return process')().pid;",
    "return globalThis.process.pid;",
    "return console.log('out');",
  ]) assert.match(outcome(body), /^refused /, body);
  // What the box gives: nothing of this process.
  assert.equal(outcome("return JSON.stringify(Object.getOwnPropertyNames(globalThis).filter((k) => /^[a-z]/.test(k) && !['globalThis', 'eval', 'isFinite', 'isNaN', 'parseFloat', 'parseInt', 'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'escape', 'unescape', 'undefined', 'core', '__core'].includes(k)));"), 'gave ');
  // A static import does not even load.
  assert.throws(() => boxOf("import fs from 'node:fs'; var core = { note: () => '1', continued: () => null };"), /Cannot use import statement/);
  // import(): there is no loader in the box, so it is refused.
  const imp = boxOf("var r = 'none'; var core = { note: () => { import('node:fs').then(() => { r = 'loaded'; }, (e) => { r = 'refused ' + e.code; }); return '1'; }, continued: () => JSON.stringify(r) };");
  imp('note');
  await new Promise((done) => setImmediate(done));
  assert.equal(imp('continued'), 'refused ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING');
  // A string from this process cannot be used to climb out either.
  const call = boxOf("var core = { note: (a) => JSON.stringify(typeof a.constructor.constructor('return process')), continued: () => null };");
  assert.throws(() => call('note', 'a string'), /Code generation from strings disallowed/);
});

test('only strings, numbers and true or false go in, only a string or null comes back, and every call has a time limit', () => {
  const call = boxOf("var core = { note: (a) => JSON.stringify(a), continued: () => ({ not: 'a string' }) };");
  assert.equal(call('note', 'x'), 'x');
  for (const bad of [{}, [], () => 1, null, undefined, Symbol('s')]) assert.throws(() => call('note', bad), /strings, numbers and true or false only/);
  assert.throws(() => call('continued'), /not a string/);
  assert.throws(() => call('nothing'), /no nothing/);
  const slow = boxOf("var core = { note: () => { for (;;) {} }, continued: () => null };", { timeoutMs: 200 });
  assert.throws(() => slow('note'), /timed out/);
  assert.throws(() => boxOf("var core = { note: () => { for (;;) {} } }; for (;;) {}", { timeoutMs: 200 }), /timed out/);
});

test('the shipped core names no way out, and works in the box', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'core.min.js'), 'utf8');
  const words = ['require', 'process', 'fetch', 'import', 'export', 'globalThis', 'eval', 'Function', 'constructor', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'Buffer', 'console', 'child_process', 'node:', 'XMLHttpRequest', 'WebSocket', 'Worker', 'Atomics', 'SharedArrayBuffer', 'WebAssembly', 'Proxy', 'Reflect', '__proto__'];
  for (const w of words) assert.ok(!src.includes(w), `core.min.js names ${w}`);
  assert.match(src, /^\/\*! Samlify Connect core\. Copyright \(c\) 2026 Samlify\. All rights reserved\./);
  // It works: a note from a short record, and a record it does not know is a no.
  const note = core()('note', JSON.stringify({ span: { asks: 2, turns: 1, chars: 8000 }, from: 'abc', ownMark: 'From your Samlify history', copy: 'samlifyCopy', tailId: '_samlify' }),
    [JSON.stringify({ type: 'user', message: { role: 'user', content: 'Move the staging database to eu-north-1' } }), JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Moved.' }] } })].join('\n'));
  assert.match(note, /Move the staging database to eu-north-1/);
  assert.equal(core()('continued', JSON.stringify({ from: 'x', note: 'n', keep: 1, linked: true, now: 0, id: 'y', salt: 's', copy: 'c', tailId: 't', head: 'h' }), 'not a record'), null);
});

test('the package holds the same core as the repository', async () => {
  const { build } = await import('../scripts/pack.mjs');
  const b = build(fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-core-pack-')));
  assert.equal(fs.readFileSync(path.join(b.dir, 'bin', 'core.min.js'), 'utf8'), fs.readFileSync(path.join(ROOT, 'src', 'core.min.js'), 'utf8'));
});
