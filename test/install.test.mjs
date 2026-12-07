// Adding Samlify to Claude Code's user settings: four hooks (recall before each prompt, the session start, sync at session
// end, the check before an edit) added once,
// next to the person's own hooks, a copy kept, a file that is not plain JSON never rewritten, and uninstall removing
// ours only. node --test --test-concurrency=1 test/install.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { addHooks, removeHooks, claudeCodeMcpArgs, HOOKS } from '../src/install.mjs';
import { tempHome } from './helpers.mjs';

const BIN = '/opt/samlify connect/bin/samlify-connect.mjs';
const fileOf = () => path.join(tempHome().home, 'claude', 'settings.json');

test('a new settings file gets the four hooks, once; the check before an edit only on edits', () => {
  const file = fileOf();
  assert.equal(addHooks({ binPath: BIN, file }).added, 4);
  assert.equal(addHooks({ binPath: BIN, file }).added, 0, 'twice is once');
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(s.hooks).sort(), ['PreToolUse', 'SessionEnd', 'SessionStart', 'UserPromptSubmit']);
  assert.deepEqual(s.hooks.PreToolUse, [{ matcher: 'Edit|Write|MultiEdit', hooks: [{ type: 'command', command: `"${process.execPath}" "${BIN}" guard`, timeout: 5, statusMessage: 'Samlify' }] }]);
  assert.match(s.hooks.SessionStart[0].hooks[0].command, / start$/);
  assert.equal(s.hooks.UserPromptSubmit.length, 1);
  assert.match(s.hooks.UserPromptSubmit[0].hooks[0].command, /"\/opt\/samlify connect\/bin\/samlify-connect.mjs" hook$/);
  assert.match(s.hooks.SessionEnd[0].hooks[0].command, / sync$/);
  assert.deepEqual([s.hooks.UserPromptSubmit[0].hooks[0].timeout, s.hooks.SessionEnd[0].hooks[0].timeout], [HOOKS.UserPromptSubmit.timeout, HOOKS.SessionEnd.timeout]);
});

test('the person\'s own settings and hooks stay; a copy is kept; uninstall removes ours only', () => {
  const file = fileOf();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const mine = { model: 'x', hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'python3 my-own.py' }] }], Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } };
  fs.writeFileSync(file, JSON.stringify(mine));
  addHooks({ binPath: BIN, file });
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(s.model, 'x');
  assert.equal(s.hooks.UserPromptSubmit.length, 2);
  assert.equal(s.hooks.Stop[0].hooks[0].command, 'say done');
  assert.deepEqual(JSON.parse(fs.readFileSync(file + '.before-samlify', 'utf8')), mine);
  assert.equal(removeHooks({ file }).removed, 4);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), mine);
});

test('settings that are not plain JSON are left as they are, with the lines to add printed', () => {
  const file = fileOf();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ // my comment\n "model": "x" }');
  const r = addHooks({ binPath: BIN, file });
  assert.equal(r.ok, false);
  assert.match(r.message, /not plain JSON[\s\S]*UserPromptSubmit/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ // my comment\n "model": "x" }');
  assert.equal(removeHooks({ file }).ok, false);
});

test('a newer copy replaces the older copy\'s hooks instead of adding a second pair', () => {
  const file = fileOf();
  addHooks({ binPath: '/old/app/0.1.0/bin/samlify-connect.mjs', file });
  assert.equal(addHooks({ binPath: BIN, file }).added, 4);
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(s.hooks.UserPromptSubmit.length, 1);
  assert.ok(s.hooks.UserPromptSubmit[0].hooks[0].command.includes(BIN));
  assert.doesNotMatch(JSON.stringify(s), /\/old\/app/);
});

test('the MCP server is added through Claude Code\'s own CLI, at user scope, with absolute paths', () => {
  const a = claudeCodeMcpArgs(BIN);
  assert.deepEqual(a.slice(0, 5), ['mcp', 'add-json', '--scope', 'user', 'samlify']);
  assert.deepEqual(JSON.parse(a[5]), { type: 'stdio', command: process.execPath, args: [BIN, 'mcp'] });
});

test('the alias goes into the shell file only when asked, and uninstall takes out that block and nothing else', async () => {
  const { addAlias, removeAlias, rcFiles } = await import('../src/install.mjs');
  const home = tempHome().home;
  const { all, mine } = rcFiles({ HOME: home, SHELL: '/bin/zsh' });
  const mineText = 'export PATH=/x:$PATH\nalias ll="ls -l"\n';
  fs.writeFileSync(mine, mineText);
  assert.equal(addAlias({ file: mine, samlifyBin: '/opt/Application Support/samlify.mjs' }).ok, true);
  assert.match(fs.readFileSync(mine, 'utf8'), /alias claude='".*" "\/opt\/Application Support\/samlify\.mjs"'/);
  addAlias({ file: mine, samlifyBin: '/opt/Application Support/samlify.mjs' });
  assert.equal(fs.readFileSync(mine, 'utf8').split('alias claude=').length, 2, 'once');
  assert.equal(removeAlias({ files: all }).removed, 1);
  assert.equal(fs.readFileSync(mine, 'utf8'), mineText);
});

test('the alias block also gives a samlify-connect command, and an older one-line block is replaced and removed whole', async () => {
  const { addAlias, removeAlias } = await import('../src/install.mjs');
  const fsm = (await import('node:fs')).default, osm = (await import('node:os')).default, pathm = (await import('node:path')).default;
  const file = pathm.join(fsm.mkdtempSync(pathm.join(osm.tmpdir(), 'alias-')), '.zshrc');
  const old = '# samlify-connect: claude opens through samlify (samlify-connect uninstall takes this out)\nalias claude=\'"/n" "/x/samlify.mjs"\'\n# samlify-connect end\n';
  fsm.writeFileSync(file, 'export A=1\n' + old + 'export B=2\n');
  assert.equal(addAlias({ file, samlifyBin: '/opt/s/bin/samlify.mjs' }).ok, true);
  const text = fsm.readFileSync(file, 'utf8');
  assert.equal((text.match(/samlify-connect end/g) || []).length, 1);
  assert.match(text, /alias samlify-connect='"[^']+" "\/opt\/s\/bin\/samlify-connect\.mjs"'/);
  assert.match(text, /export B=2/);
  removeAlias({ files: [file] });
  assert.equal(fsm.readFileSync(file, 'utf8'), 'export A=1\nexport B=2\n');
});
