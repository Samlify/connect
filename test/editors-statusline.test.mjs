// What setup changes outside Claude Code's hooks for the editors and the plan's limits: the editors' wrapper setting
// (src/editors.mjs), edited in place with every other setting and comment kept, and taken out again only when it is
// still Samlify's; the status line (src/statusline.mjs, install.mjs), where the person's own command keeps printing
// exactly what it printed, and uninstall puts it back exactly; and the limit numbers it keeps and the usage report sends
// (src/limits.mjs, src/usage.mjs). Every name and text is SYNTHETIC.
// node --test test/editors-statusline.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BIN, startServer, pairedHome } from './helpers.mjs';
import { SETTING, withSetting, withoutSetting, readJsonc, addEditors, removeEditors, writeLauncher, launcherPath, editorSettingsFiles } from '../src/editors.mjs';
import { addStatusLine, removeStatusLine, addHooks } from '../src/install.mjs';
import { readLimits, limitsFromStatus, noteLimits } from '../src/limits.mjs';
import { limitsPayload, savingPayload, sendLimits, sendUsage, USAGE_PATH } from '../src/usage.mjs';
import { createEngine } from '../src/engine.mjs';
import { loadDevice } from '../src/device.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-edit-'));
const LAUNCH = '/Users/someone/Library/Application Support/Samlify/connect/samlify-ext';

const JSONC = `// My own settings, keep this comment
{
    "editor.fontSize": 14, // and this one
    /* a block
       comment */
    "files.exclude": { "**/.git": true, },
    "workbench.colorTheme": "Default Dark+",
}
`;

test('the wrapper setting is added with every comment and every other setting kept, and taking it out gives the same text back', () => {
  const added = withSetting(JSONC, SETTING, LAUNCH);
  assert.ok(added);
  for (const keep of ['// My own settings, keep this comment', '// and this one', '/* a block\n       comment */', '"files.exclude": { "**/.git": true, }']) assert.ok(added.includes(keep), keep);
  const data = readJsonc(added);
  assert.equal(data[SETTING], LAUNCH);
  const { [SETTING]: _w, ...rest } = data;
  void _w;
  assert.deepEqual(rest, readJsonc(JSONC));
  assert.equal(withoutSetting(added, SETTING), JSONC);
  // Plain JSON, one line, empty, and an empty object.
  for (const text of ['{"a":1}', '{\n  "a": 1\n}\n', '', '{}', '{\n}\n']) {
    const t = withSetting(text, SETTING, LAUNCH);
    assert.ok(t, JSON.stringify(text));
    assert.equal(readJsonc(t)[SETTING], LAUNCH);
    if (text.trim()) assert.deepEqual(readJsonc(withoutSetting(t, SETTING)), readJsonc(text));
  }
  assert.equal(withoutSetting('{\n    "a": 1,\n    "claudeCode.claudeProcessWrapper": "x"\n}\n', SETTING), '{\n    "a": 1\n}\n');
  // Not settings, or the key twice: left alone.
  assert.equal(withSetting('{ "a": 1 ', SETTING, LAUNCH), null);
  assert.equal(withSetting('[1,2]', SETTING, LAUNCH), null);
  assert.equal(withSetting(`{"${SETTING}": "a", "${SETTING}": "b"}`, SETTING, LAUNCH), null);
});

test('setup points the editors to the launcher, keeps a wrapper of the person\'s own, and uninstall takes out only Samlify\'s', () => {
  const dir = tmp();
  const launcher = writeLauncher({ dir, entry: path.join(dir, 'current', 'bin', 'samlify-ext.mjs') });
  assert.equal(launcher, launcherPath(dir));
  assert.match(fs.readFileSync(launcher, 'utf8'), /exec "\$@"\n$/);
  const code = path.join(dir, 'Code.json'), cursor = path.join(dir, 'Cursor.json'), own = path.join(dir, 'Own.json'), broken = path.join(dir, 'Broken.json');
  fs.writeFileSync(code, JSONC);
  fs.writeFileSync(cursor, '{\n  "editor.tabSize": 2\n}\n');
  fs.writeFileSync(own, `{\n  "${SETTING}": "/usr/local/bin/my-wrapper",\n  "x": 1\n}\n`);
  fs.writeFileSync(broken, '{ "a": 1, oops }');
  const before = Object.fromEntries([code, cursor, own, broken].map((f) => [f, fs.readFileSync(f, 'utf8')]));
  const r = addEditors({ files: [code, cursor, own, broken], launcher });
  assert.deepEqual(r.map((x) => x.result), ['set', 'set', 'theirs', 'skipped']);
  assert.equal(readJsonc(fs.readFileSync(code, 'utf8'))[SETTING], launcher);
  assert.equal(fs.readFileSync(own, 'utf8'), before[own]);
  assert.equal(fs.readFileSync(broken, 'utf8'), before[broken]);
  assert.deepEqual(addEditors({ files: [code], launcher }).map((x) => x.result), ['kept']);
  const u = removeEditors({ files: [code, cursor, own, broken], dir });
  assert.deepEqual(u.map((x) => x.result), ['removed', 'removed', 'none', 'skipped']);
  for (const f of [code, cursor, own, broken]) assert.equal(fs.readFileSync(f, 'utf8'), before[f], f);
});

function runStatus(env, input) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [BIN, 'status-line'], { env: { ...process.env, ...env } });
    const out = [];
    c.stdout.on('data', (d) => out.push(d));
    c.on('exit', (code) => resolve({ code, out: Buffer.concat(out) }));
    c.stdin.end(input);
  });
}
const STATUS_IN = JSON.stringify({ session_id: 'stub', model: { id: 'stub' }, rate_limits: { seven_day: { used_percentage: 33, resets_at: 1796691600 }, five_hour: { used_percentage: 12.5, resets_at: 1796600000 } } });

test('the status line: the person\'s own command gets the same input and its output passes byte for byte; only the limit numbers are kept; uninstall puts theirs back exactly', async () => {
  const h = tmp();
  const env = { HOME: h, SAMLIFY_CONNECT_HOME: path.join(h, 'connect'), CLAUDE_CONFIG_DIR: path.join(h, 'claude') };
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR);
  const file = path.join(env.CLAUDE_CONFIG_DIR, 'settings.json');
  // Their command echoes its input's length and a few odd bytes, with no newline at the end.
  const theirs = { type: 'command', command: `node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write("\\u001b[32mmine "+s.length+" å\\t"))'`, padding: 0 };
  const settings = { model: 'stub-model', statusLine: theirs, hooks: {} };
  fs.writeFileSync(file, JSON.stringify(settings, null, 2));
  const bin = path.join(h, 'connect', 'current', 'bin', 'samlify-connect.mjs');
  assert.deepEqual(addStatusLine({ binPath: bin, file, dir: env.SAMLIFY_CONNECT_HOME }), { ok: true, file, changed: true });
  const now = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(now.model, 'stub-model');
  assert.equal(now.statusLine.padding, 0);
  assert.match(now.statusLine.command, /samlify-connect\.mjs" status-line$/);
  // Again: nothing moves, and theirs stays kept (not ours saved over it).
  assert.equal(addStatusLine({ binPath: bin, file, dir: env.SAMLIFY_CONNECT_HOME }).changed, false);

  const direct = await new Promise((resolve) => {
    const c = spawn('/bin/sh', ['-c', theirs.command]);
    const out = [];
    c.stdout.on('data', (d) => out.push(d));
    c.on('exit', () => resolve(Buffer.concat(out)));
    c.stdin.end(STATUS_IN);
  });
  const through = await runStatus(env, STATUS_IN);
  assert.equal(through.code, 0);
  assert.ok(through.out.equals(direct), `${through.out} vs ${direct}`);
  assert.equal(direct.toString('utf8'), `\u001b[32mmine ${Buffer.byteLength(STATUS_IN)} å\t`);
  const kept = readLimits(env.SAMLIFY_CONNECT_HOME);
  assert.deepEqual({ w: kept.seven_day.used, wr: kept.seven_day.resets, h: kept.five_hour.used, hr: kept.five_hour.resets }, { w: 33, wr: 1796691600, h: 12.5, hr: 1796600000 });
  const raw = fs.readFileSync(path.join(env.SAMLIFY_CONNECT_HOME, 'limits.json'), 'utf8');
  assert.ok(!raw.includes('stub'), 'nothing but numbers');

  // Garbage in: nothing kept, theirs still runs with it and its output comes through.
  const garbage = await runStatus(env, 'not json at all \u0000ÿ');
  assert.equal(garbage.code, 0);
  assert.match(garbage.out.toString('utf8'), /^\u001b\[32mmine \d+ å\t$/);
  const empty = await runStatus(env, '');
  assert.equal(empty.code, 0);

  removeStatusLine({ file, dir: env.SAMLIFY_CONNECT_HOME });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), settings);
});

test('without a status line of their own: ours prints nothing, and uninstall leaves none; one they set since is left alone', async () => {
  const h = tmp();
  const env = { HOME: h, SAMLIFY_CONNECT_HOME: path.join(h, 'connect'), CLAUDE_CONFIG_DIR: path.join(h, 'claude') };
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR);
  const file = path.join(env.CLAUDE_CONFIG_DIR, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ theme: 'dark' }));
  addStatusLine({ binPath: path.join(h, 'b', 'samlify-connect.mjs'), file, dir: env.SAMLIFY_CONNECT_HOME });
  const r = await runStatus(env, STATUS_IN);
  assert.equal(r.code, 0);
  assert.equal(r.out.length, 0);
  removeStatusLine({ file, dir: env.SAMLIFY_CONNECT_HOME });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { theme: 'dark' });

  addStatusLine({ binPath: path.join(h, 'b', 'samlify-connect.mjs'), file, dir: env.SAMLIFY_CONNECT_HOME });
  const later = { theme: 'dark', statusLine: { type: 'command', command: 'echo later' } };
  fs.writeFileSync(file, JSON.stringify(later));
  removeStatusLine({ file, dir: env.SAMLIFY_CONNECT_HOME });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), later);
  // Not a command status line: not touched at all.
  fs.writeFileSync(file, JSON.stringify({ statusLine: 'odd' }));
  assert.equal(addStatusLine({ binPath: path.join(h, 'b', 'samlify-connect.mjs'), file, dir: env.SAMLIFY_CONNECT_HOME }).changed, false);
  // The hooks still go in next to it, as before.
  assert.equal(addHooks({ binPath: path.join(h, 'b', 'samlify-connect.mjs'), file }).ok, true);
});

test('limit numbers: only numbers that read are kept (NaN, text and impossible times are not), and an equal reading does not rewrite the file', () => {
  const dir = tmp();
  assert.equal(limitsFromStatus({ rate_limits: { seven_day: { used_percentage: Number.NaN, resets_at: 1796691600 } } }), null);
  assert.equal(limitsFromStatus({ rate_limits: { seven_day: { used_percentage: '33', resets_at: 1796691600 } } }), null);
  assert.equal(limitsFromStatus({ rate_limits: { seven_day: { used_percentage: 33, resets_at: 1796691600000 } } }), null);
  assert.equal(limitsFromStatus(null), null);
  const found = limitsFromStatus(JSON.parse(STATUS_IN));
  assert.equal(noteLimits(found, { dir, now: 1_796_000_000_000 }), true);
  assert.equal(noteLimits(found, { dir, now: 1_796_000_060_000 }), false);
  assert.equal(noteLimits(found, { dir, now: 1_796_004_000_000 }), true);
});

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.close(); });

test('the usage report: the Claude week and five-hour window and the time zone as named whole numbers, in a kind of their own; the saving report is as before', async () => {
  assert.deepEqual(limitsPayload('0.3.9', { seven_day: { resets_at: 1796691600, used: 33 }, five_hour: { resets_at: 1796600000, used: 13 } }, 60),
    { event: 'limits', client: '0.3.9', seven_day_resets_at: 1796691600, seven_day_used_pct: 33, five_hour_resets_at: 1796600000, five_hour_used_pct: 13, tz_offset_min: 60 });
  assert.equal(limitsPayload('0.3.9', { seven_day: null, five_hour: null }, 60), null);
  assert.equal(limitsPayload('0.3.9', { seven_day: { resets_at: 1796691600, used: Number.NaN } }, 60), null);
  assert.equal(limitsPayload('0.3.9', { seven_day: { resets_at: 1796691600, used: 33 } }, Number.NaN), null);
  // The saving payload keeps exactly its keys (the server refuses any other).
  const m = { used: 1, would: 2, measured: 1, saves: 0, times: 2 };
  assert.deepEqual(Object.keys(savingPayload('0.3.9', null, m, m)), ['event', 'client', 'claude', 'used', 'without', 'measured', 'saves', 'day_used', 'day_without', 'day_measured', 'day_saves', 'times']);

  const t = await pairedHome(srv);
  const dir = t.env.SAMLIFY_CONNECT_HOME;
  const engine = createEngine({ device: loadDevice(dir), logDir: dir });
  const now = Date.now();
  // None known yet: nothing sent.
  assert.equal(await sendLimits({ engine, client: '0.3.9', dir, now }), false);
  noteLimits({ seven_day: { used: 41.6, resets: Math.floor(now / 1000) + 86_400 } }, { dir, now });
  const n0 = srv.usage.length;
  await sendUsage({ engine, client: '0.3.9', dir, now, env: t.env });
  const sent = srv.usage.slice(n0).map((u) => u.body).find((b) => b.event === 'limits');
  assert.deepEqual(sent, { event: 'limits', client: '0.3.9', seven_day_resets_at: Math.floor(now / 1000) + 86_400, seven_day_used_pct: 42, five_hour_resets_at: null, five_hour_used_pct: null, tz_offset_min: -new Date(now).getTimezoneOffset() });
  assert.equal(await sendLimits({ engine, client: '0.3.9', dir, now: now + 60_000 }), false);
  void USAGE_PATH;
});

test('setup and uninstall end to end: VS Code and Cursor point to a launcher that runs the editor\'s claude through Samlify, the status line is ours in front of theirs, and uninstall gives both files back as they were', async () => {
  const { tempHome, runBin, CODE } = await import('./helpers.mjs');
  const t = tempHome();
  const fake = path.join(t.home, 'fake-claude.sh');
  fs.writeFileSync(fake, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const env = { ...t.env, SAMLIFY_CLAUDE_BIN: fake, SAMLIFY_AUTOUPDATE: '0', SHELL: '/bin/zsh' };
  const support = process.platform === 'darwin' ? path.join(t.home, 'Library', 'Application Support') : path.join(t.home, '.config');
  const code = path.join(support, 'Code', 'User', 'settings.json');
  const cursor = path.join(support, 'Cursor', 'User', 'settings.json');
  fs.mkdirSync(path.dirname(code), { recursive: true });
  fs.mkdirSync(path.dirname(cursor), { recursive: true });
  fs.writeFileSync(code, JSONC);
  fs.writeFileSync(cursor, '{\n  "editor.tabSize": 2\n}\n');
  fs.mkdirSync(t.env.CLAUDE_CONFIG_DIR, { recursive: true });
  const claudeSettings = path.join(t.env.CLAUDE_CONFIG_DIR, 'settings.json');
  const theirs = { type: 'command', command: 'printf mine', padding: 1 };
  fs.writeFileSync(claudeSettings, JSON.stringify({ statusLine: theirs }));
  const before = { code: fs.readFileSync(code, 'utf8'), cursor: fs.readFileSync(cursor, 'utf8') };

  const r = await runBin(['setup', CODE, '--engine', srv.url], env);
  assert.equal(r.status, 0, r.stderr);
  const launcher = readJsonc(fs.readFileSync(code, 'utf8'))[SETTING];
  assert.equal(launcher, path.join(t.env.SAMLIFY_CONNECT_HOME, 'samlify-ext'));
  assert.equal(readJsonc(fs.readFileSync(cursor, 'utf8'))[SETTING], launcher);
  assert.ok(!launcher.endsWith('.mjs'), 'the editor would run a .mjs with its own runtime');
  // The launcher runs the editor's claude through Samlify: a version check comes back unchanged.
  const stub = path.join(path.dirname(BIN), '..', 'test', 'stub-stream-claude.mjs');
  const v = await new Promise((ok) => { const c = spawn(launcher, [stub, '--version'], { env: { ...process.env, ...env } }); let o = ''; c.stdout.on('data', (d) => { o += d; }); c.on('exit', (status) => ok({ status, o })); });
  assert.deepEqual(v, { status: 0, o: '2.1.334 (Claude Code)\n' });
  const sl = JSON.parse(fs.readFileSync(claudeSettings, 'utf8')).statusLine;
  assert.equal(sl.padding, 1);
  assert.match(sl.command, /current\/bin\/samlify-connect\.mjs" status-line$/);

  const u = await runBin(['uninstall'], env);
  assert.equal(u.status, 0, u.stderr);
  assert.equal(fs.readFileSync(code, 'utf8'), before.code);
  assert.equal(fs.readFileSync(cursor, 'utf8'), before.cursor);
  assert.deepEqual(JSON.parse(fs.readFileSync(claudeSettings, 'utf8')).statusLine, theirs);
});

test('the editors setup looks for: VS Code, Insiders, Cursor and Samlify\'s own VS Code build, on macOS and Linux, only where a settings file exists', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-editors-'));
  const apps = ['Code', 'Code - Insiders', 'Cursor', 'SamlifyArbetsytaIDE'];
  for (const [platform, base] of [['darwin', path.join(home, 'Library', 'Application Support')], ['linux', path.join(home, '.config')]]) {
    for (const a of apps) { fs.mkdirSync(path.join(base, a, 'User'), { recursive: true }); fs.writeFileSync(path.join(base, a, 'User', 'settings.json'), '{}'); }
    fs.mkdirSync(path.join(base, 'Other', 'User'), { recursive: true });
    fs.writeFileSync(path.join(base, 'Other', 'User', 'settings.json'), '{}');
    assert.deepEqual(editorSettingsFiles({ HOME: home }, platform), apps.map((a) => path.join(base, a, 'User', 'settings.json')));
  }
  assert.deepEqual(editorSettingsFiles({ HOME: home }, 'win32'), []);
});

test('other VS Code builds are found when they have the Claude Code extension or its settings, on macOS and Linux; others are left alone', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-forks-'));
  const settings = (base, app, text = '{}') => { fs.mkdirSync(path.join(base, app, 'User'), { recursive: true }); fs.writeFileSync(path.join(base, app, 'User', 'settings.json'), text); return path.join(base, app, 'User', 'settings.json'); };
  const ext = (dir) => fs.mkdirSync(path.join(dir, 'extensions', 'anthropic.claude-code-2.1.300-darwin-arm64'), { recursive: true });
  ext(path.join(home, '.windsurf'));
  for (const [platform, base] of [['darwin', path.join(home, 'Library', 'Application Support')], ['linux', path.join(home, '.config')]]) {
    const code = settings(base, 'Code');
    const windsurf = settings(base, 'Windsurf'); // extension in ~/.windsurf/extensions
    const anti = settings(base, 'Antigravity', '{\n  // mine\n  "claudeCode.preferredLocation": "panel"\n}\n'); // its settings name claudeCode
    const own = settings(base, 'My Editor'); // extension in the app's own folder
    ext(path.join(base, 'My Editor'));
    const ran = settings(base, 'Trae'); // the extension has run there
    fs.mkdirSync(path.join(base, 'Trae', 'User', 'globalStorage', 'anthropic.claude-code'), { recursive: true });
    settings(base, 'Notes App'); // a VS Code layout without Claude Code: left alone
    settings(base, 'Other', '{"editor.fontSize": 13}');
    fs.mkdirSync(path.join(base, 'Kiro', 'User'), { recursive: true }); // no settings file: nothing to edit
    assert.deepEqual(editorSettingsFiles({ HOME: home }, platform), [code, anti, own, ran, windsurf]);
  }
  // The same safe edit as for VS Code: setup adds the launcher, every comment stays, uninstall takes out only ours.
  const base = path.join(home, 'Library', 'Application Support');
  const anti = path.join(base, 'Antigravity', 'User', 'settings.json');
  const before = fs.readFileSync(anti, 'utf8');
  const launcher = path.join(home, 'connect', 'samlify-ext');
  const set = addEditors({ files: editorSettingsFiles({ HOME: home }, 'darwin'), launcher });
  assert.ok(set.every((s) => s.result === 'set'), JSON.stringify(set));
  assert.match(fs.readFileSync(anti, 'utf8'), /\/\/ mine[\s\S]*"claudeCode\.claudeProcessWrapper": /);
  removeEditors({ files: editorSettingsFiles({ HOME: home }, 'darwin'), dir: path.join(home, 'connect') });
  assert.equal(fs.readFileSync(anti, 'utf8'), before);
});
