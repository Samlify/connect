// Samlify in the menu bar (src/menubar.mjs, connect/menubar/): asked once, only on a Mac once the app is out; the app is
// fetched, refused unless its pinned SHA-256 matches, adds its own login item, and off and uninstall take the app and
// the login item out completely. The app's own text is checked against the files it reads when a build of it is here
// (connect/menubar/build.sh, or SAMLIFY_MENUBAR_APP). launchctl is never run for real. Every path, number and text is
// SYNTHETIC.
// node --test --test-concurrency=1 test/menubar.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tempHome, runBin, ROOT } from './helpers.mjs';
import { offerMenubar, menubarOn, menubarOff, menubarChoice, noteMenubar, agentFile, appDir, exeOf, fileOf, MENUBAR, MENUBAR_SOON, MENUBAR_OFF } from '../src/menubar.mjs';
import { saverChoice } from '../src/implementer.mjs';
import { readSent } from '../src/sent.mjs';
import { USER_AGENT } from '../src/notice.mjs';

const MAC = process.platform === 'darwin';
const PIN = 'a'.repeat(64);
const LABEL = 'com.samlify.connect.menubar';
const BUILT = process.env.SAMLIFY_MENUBAR_APP || path.join(ROOT, 'menubar', 'build', 'Samlify Connect.app');
const BIN_APP = exeOf(path.dirname(BUILT));
const built = MAC && fs.existsSync(BIN_APP);

test('asked only on a Mac, only once the app is out, and only once; kept apart from the saver answer', () => {
  const { env } = tempHome();
  assert.equal(offerMenubar({ env, platform: 'linux', pin: PIN }), false);
  assert.equal(offerMenubar({ env, platform: 'darwin', pin: null }), false, 'no pinned hash: not out yet');
  assert.equal(offerMenubar({ env, platform: 'darwin', pin: 'abc' }), false);
  assert.equal(offerMenubar({ env, platform: 'darwin', pin: PIN, release: '21.6.0' }), false, 'macOS 12: the app does not start there');
  assert.equal(offerMenubar({ env, platform: 'darwin', pin: PIN, release: 'x' }), false);
  assert.equal(offerMenubar({ env, platform: 'darwin', pin: PIN, release: '22.1.0' }), true);
  assert.equal(offerMenubar({ env, platform: 'darwin', pin: PIN }), true);
  noteMenubar(false, env);
  assert.equal(menubarChoice(env), false);
  assert.equal(saverChoice(env), null, 'the saver question is still unanswered');
  assert.equal(offerMenubar({ env, platform: 'darwin', pin: PIN }), false, 'an answered no is kept');
});

test('as shipped, the app is not offered until its hash is pinned, and on sends nothing', async () => {
  const { env } = tempHome();
  if (MENUBAR.sha256 !== null) assert.match(MENUBAR.sha256, /^[0-9a-f]{64}$/);
  let fetched = 0;
  assert.equal(await menubarOn({ env, cli: '/c.mjs', fetchImpl: async () => { fetched++; }, pin: null, platform: 'darwin' }), false);
  assert.equal(await menubarOn({ env, cli: '/c.mjs', fetchImpl: async () => { fetched++; }, pin: PIN, platform: 'linux' }), false);
  assert.equal(fetched, 0);
  assert.deepEqual(readSent(env.SAMLIFY_CONNECT_HOME), []);
});

// A stand-in app whose --install and --uninstall do what the real one does with the login item file and log their
// arguments, zipped the way the release zips it. Or the real build, when `real`.
function zipOf(home, { real = false, body } = {}) {
  const src = path.join(home, 'src', 'Samlify Connect.app');
  if (real) fs.cpSync(BUILT, src, { recursive: true });
  else {
    fs.mkdirSync(path.dirname(exeOf(path.dirname(src))), { recursive: true });
    // It writes its arguments where --agent says, as the real one writes its launch agent there.
    fs.writeFileSync(exeOf(path.dirname(src)), body ?? `#!/bin/sh
all="$*"
echo "$all" >> "$SAMLIFY_CONNECT_HOME/../app.log"
for a in "$@"; do [ -n "$next" ] && f="$a"; next=; [ "$a" = --agent ] && next=1; done
mkdir -p "$(dirname "$f")" && echo "$all" > "$f"
`, { mode: 0o755 });
  }
  const zip = path.join(home, 'app.zip');
  fs.rmSync(zip, { force: true });
  assert.equal(spawnSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', src, zip]).status, 0);
  fs.rmSync(path.join(home, 'src'), { recursive: true, force: true });
  return fs.readFileSync(zip);
}
const served = (bytes) => async () => new Response(bytes, { status: 200 });
const hashOf = (b) => crypto.createHash('sha256').update(b).digest('hex');
// launchctl replaced by a stub that keeps what it was asked; the download address is this computer's.
function stubbed(env, home) {
  const stub = path.join(home, 'launchctl');
  fs.writeFileSync(stub, `#!/bin/sh\necho "$@" >> "${home}/launchctl.log"\n`, { mode: 0o755 });
  env.SAMLIFY_LAUNCHCTL = stub;
  env.SAMLIFY_UPDATE_URL = 'http://127.0.0.1:9';
  fs.mkdirSync(env.SAMLIFY_CONNECT_HOME, { recursive: true });
  return () => { try { return fs.readFileSync(path.join(home, 'launchctl.log'), 'utf8').trim().split('\n'); } catch { return []; } };
}

test('a zip whose hash is not the pinned one is refused, and nothing is installed', { skip: !MAC && 'needs ditto' }, async () => {
  const { env, home } = tempHome();
  stubbed(env, home);
  assert.equal(await menubarOn({ env, cli: '/c.mjs', fetchImpl: served(zipOf(home)), pin: PIN, platform: 'darwin' }), false);
  assert.equal(fs.existsSync(appDir(env)), false);
  assert.equal(fs.existsSync(agentFile(env)), false);
  assert.equal(menubarChoice(env), null);
  // The request was logged before it was made, with no body.
  assert.deepEqual(readSent(env.SAMLIFY_CONNECT_HOME).map((e) => [e.url, e.body]), [['http://127.0.0.1:9/' + fileOf(PIN), null]]);
  // A download that fails, or an error page, installs nothing either.
  assert.equal(await menubarOn({ env, cli: '/c.mjs', fetchImpl: async () => { throw new Error('offline'); }, pin: PIN, platform: 'darwin' }), false);
  assert.equal(await menubarOn({ env, cli: '/c.mjs', fetchImpl: async () => new Response('no', { status: 404 }), pin: PIN, platform: 'darwin' }), false);
  assert.deepEqual(fs.readdirSync(env.SAMLIFY_CONNECT_HOME).filter((f) => f.startsWith('menubar')), []);
});

test('on unpacks the pinned app and lets it add its login item; off takes both out completely', { skip: !MAC && 'needs ditto' }, async () => {
  const { env, home } = tempHome();
  const calls = stubbed(env, home);
  const zip = zipOf(home), pin = hashOf(zip);
  assert.equal(await menubarOn({ env, cli: '/c/samlify-connect.mjs', node: '/n/node', fetchImpl: served(zip), pin, platform: 'darwin' }), true);
  assert.equal(fs.readFileSync(agentFile(env), 'utf8').trim(), `--install --agent ${agentFile(env)} --dir ${env.SAMLIFY_CONNECT_HOME} --node /n/node --cli /c/samlify-connect.mjs --claude-config ${env.CLAUDE_CONFIG_DIR}`);
  assert.equal(menubarChoice(env), true);
  assert.deepEqual(fs.readdirSync(env.SAMLIFY_CONNECT_HOME).filter((f) => f.startsWith('menubar')).sort(), ['menubar', 'menubar.json'], 'no download left behind');
  // On again: the old login item is taken out first (here, not by the old app), then the new app adds it.
  const label = path.basename(agentFile(env), '.plist'), uid = process.getuid();
  assert.equal(await menubarOn({ env, cli: '/c.mjs', fetchImpl: served(zip), pin, platform: 'darwin' }), true);
  assert.deepEqual(fs.readFileSync(path.join(home, 'app.log'), 'utf8').trim().split('\n').map((l) => l.split(' ')[0]), ['--install', '--install']);
  assert.deepEqual(calls(), [`bootout gui/${uid}/${label}`, `bootout gui/${uid}/${label}`]);

  assert.equal(menubarOff(env), true);
  assert.equal(fs.existsSync(appDir(env)), false);
  assert.equal(fs.existsSync(agentFile(env)), false);
  assert.equal(menubarOff(env), true, 'off with nothing there is still done');
});

test('an app that cannot add its login item is taken out again', { skip: !MAC && 'needs ditto' }, async () => {
  const { env, home } = tempHome();
  stubbed(env, home);
  const zip = zipOf(home, { body: '#!/bin/sh\nexit 1\n' });
  assert.equal(await menubarOn({ env, cli: '/c.mjs', fetchImpl: served(zip), pin: hashOf(zip), platform: 'darwin' }), false);
  assert.equal(fs.existsSync(appDir(env)), false);
  assert.equal(menubarChoice(env), null);
});

test('the real app adds one launch agent with its own path and the arguments, and takes it out', { skip: !built && 'the app is not built here' }, async () => {
  const { env, home } = tempHome();
  const calls = stubbed(env, home);
  const zip = zipOf(home, { real: true });
  assert.equal(await menubarOn({ env, cli: '/c/samlify-connect.mjs', node: '/n/node', fetchImpl: served(zip), pin: hashOf(zip), platform: 'darwin' }), true);
  const f = agentFile(env);
  assert.equal(spawnSync('plutil', ['-lint', '-s', f]).status, 0);
  const j = JSON.parse(spawnSync('plutil', ['-convert', 'json', '-o', '-', f], { encoding: 'utf8' }).stdout);
  const label = path.basename(f, '.plist');
  assert.match(label, /^com\.samlify\.connect\.menubar\.[0-9a-f]{12}$/, 'a folder of its own: never the person\'s label');
  assert.deepEqual(j, { Label: label, ProgramArguments: [exeOf(appDir(env)), '--dir', env.SAMLIFY_CONNECT_HOME, '--node', '/n/node', '--cli', '/c/samlify-connect.mjs'], RunAtLoad: true, LimitLoadToSessionType: 'Aqua', ProcessType: 'Interactive', EnvironmentVariables: { CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR } });
  assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /model|effort|permission|KeepAlive/i);
  const uid = process.getuid();
  assert.deepEqual(calls(), [`bootout gui/${uid}/${label}`, `bootout gui/${uid}/${label}`, `bootstrap gui/${uid} ${f}`]);
  assert.equal(menubarOff(env), true);
  assert.equal(calls().at(-1), `bootout gui/${uid}/${label}`);
  assert.equal(fs.existsSync(f), false);
  // Without CLAUDE_CONFIG_DIR the agent has no environment of its own; a label that is not ours is refused.
  delete env.CLAUDE_CONFIG_DIR;
  assert.equal(await menubarOn({ env, cli: '/c.mjs', node: '/n/node', fetchImpl: served(zip), pin: hashOf(zip), platform: 'darwin' }), true);
  assert.equal(JSON.parse(spawnSync('plutil', ['-convert', 'json', '-o', '-', f], { encoding: 'utf8' }).stdout).EnvironmentVariables, undefined);
  for (const bad of [path.join(home, 'com.example.other.plist'), path.join(home, `${LABEL}.txt`), `${LABEL}.plist`]) {
    assert.equal(spawnSync(exeOf(appDir(env)), ['--install', '--agent', bad, '--dir', home, '--node', '/n', '--cli', '/c'], { env }).status, 1, bad);
    assert.equal(fs.existsSync(bad), false);
  }
  assert.equal(menubarOff(env), true);
});

// The commands, end to end, with launchctl replaced by a stub.
async function planted() {
  const t = tempHome();
  stubbed(t.env, t.home);
  const zip = zipOf(t.home);
  assert.equal(await menubarOn({ env: t.env, cli: '/c.mjs', fetchImpl: served(zip), pin: hashOf(zip), platform: 'darwin' }), true);
  return t;
}

test('menubar off: the app and the login item are gone, and the answer is kept as no', { skip: !MAC && 'needs ditto' }, async () => {
  const { env } = await planted();
  const r = await runBin(['menubar', 'off'], env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, MENUBAR_OFF.join('\n') + '\n');
  assert.equal(fs.existsSync(appDir(env)), false);
  assert.equal(fs.existsSync(agentFile(env)), false);
  assert.equal(menubarChoice(env), false);
});

test('uninstall takes the menu bar app, its login item and the answer out too, so a new setup asks again', { skip: !MAC && 'needs ditto' }, async () => {
  const { env } = await planted();
  env.SAMLIFY_CLAUDE_BIN = '/usr/bin/true';
  assert.equal(menubarChoice(env), true);
  const r = await runBin(['uninstall'], env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(appDir(env)), false);
  assert.equal(fs.existsSync(agentFile(env)), false);
  assert.equal(menubarChoice(env), null);
});

test('off stops the login item even when the app itself is gone', { skip: !MAC && 'needs ditto' }, async () => {
  const { env, home } = await planted();
  fs.rmSync(appDir(env), { recursive: true });
  fs.writeFileSync(path.join(home, 'launchctl.log'), '');
  assert.equal(menubarOff(env), true);
  assert.deepEqual(fs.readFileSync(path.join(home, 'launchctl.log'), 'utf8').trim().split('\n'), [`bootout gui/${process.getuid()}/${path.basename(agentFile(env), '.plist')}`]);
  assert.equal(fs.existsSync(agentFile(env)), false);
});

test('a folder set by SAMLIFY_CONNECT_HOME alone never touches the person\'s own login item', { skip: !MAC && 'needs ditto' }, async () => {
  // The person's own place, read only: its state before and after must be the same.
  const own = path.join(os.homedir(), 'Library/LaunchAgents', `${LABEL}.plist`);
  assert.equal(agentFile({}), own, 'Samlify\'s own folder: the person\'s login item');
  const before = fs.statSync(own, { throwIfNoEntry: false })?.mtimeMs ?? null;
  const { home } = tempHome();
  // Only SAMLIFY_CONNECT_HOME set: HOME is the real one, as in a bench run.
  const env = { SAMLIFY_CONNECT_HOME: path.join(home, 'connect'), SAMLIFY_KEYCHAIN: '0', SAMLIFY_AUTOUPDATE: '0', HOME: os.homedir() };
  const calls = stubbed(env, home);
  assert.ok(agentFile(env).startsWith(env.SAMLIFY_CONNECT_HOME + path.sep), agentFile(env));
  assert.notEqual(path.basename(agentFile(env)), `${LABEL}.plist`);
  const zip = zipOf(home, built ? { real: true } : {});
  assert.equal(await menubarOn({ env, cli: '/c.mjs', fetchImpl: served(zip), pin: hashOf(zip), platform: 'darwin' }), true);
  assert.ok(fs.existsSync(agentFile(env)));
  assert.equal(menubarOff(env), true);
  const r = await runBin(['menubar', 'off'], env);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(calls().length >= 3);
  for (const c of calls()) assert.doesNotMatch(c, new RegExp(`/${LABEL.replace(/\./g, '\\.')}(\\s|$)|LaunchAgents`), c);
  assert.equal(fs.statSync(own, { throwIfNoEntry: false })?.mtimeMs ?? null, before);
});

test('the download is named by its hash, says the program\'s name, is capped at 2 MB, and leaves no part behind', { skip: !MAC && 'needs ditto' }, async () => {
  const { env, home } = tempHome();
  stubbed(env, home);
  assert.equal(fileOf(PIN), `samlify-menubar-${PIN.slice(0, 16)}.zip`);
  const zip = zipOf(home), pin = hashOf(zip);
  const asked = [];
  const spy = async (url, opts) => { asked.push([url, opts.headers['user-agent'], opts.redirect]); return new Response(zip); };
  assert.equal(await menubarOn({ env, cli: '/c.mjs', fetchImpl: spy, pin, platform: 'darwin' }), true);
  assert.deepEqual(asked, [[`http://127.0.0.1:9/samlify-menubar-${pin.slice(0, 16)}.zip`, USER_AGENT, 'error']]);
  menubarOff(env);
  const left = () => fs.readdirSync(env.SAMLIFY_CONNECT_HOME).filter((f) => f.startsWith('menubar'));
  // Over 2 MB, by its header or by what came: refused, nothing kept.
  const big = Buffer.alloc(2 ** 21 + 1);
  assert.equal(await menubarOn({ env, cli: '/c.mjs', fetchImpl: async () => new Response(big), pin: hashOf(big), platform: 'darwin' }), false);
  assert.equal(await menubarOn({ env, cli: '/c.mjs', fetchImpl: async () => new Response(zip, { headers: { 'content-length': String(2 ** 21 + 1) } }), pin, platform: 'darwin' }), false);
  // A body cut off mid-way, and a file with the right hash that does not unpack: no part of either is left.
  const cut = async () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(zip.subarray(0, 100))); c.error(new Error('cut')); } }));
  assert.equal(await menubarOn({ env, cli: '/c.mjs', fetchImpl: cut, pin, platform: 'darwin' }), false);
  const junk = Buffer.from('not a zip');
  assert.equal(await menubarOn({ env, cli: '/c.mjs', fetchImpl: async () => new Response(junk), pin: hashOf(junk), platform: 'darwin' }), false);
  assert.deepEqual(left(), []);
  // One left by a run that was killed is taken by the next on.
  fs.mkdirSync(path.join(env.SAMLIFY_CONNECT_HOME, 'menubar.incoming'));
  fs.writeFileSync(path.join(env.SAMLIFY_CONNECT_HOME, 'menubar.incoming', 'z'), 'x');
  assert.equal(await menubarOn({ env, cli: '/c.mjs', fetchImpl: async () => new Response(junk), pin: hashOf(junk), platform: 'darwin' }), false);
  assert.deepEqual(left(), []);
});

test('menubar on, as shipped before the app is pinned: says it is not out yet, no request, nothing installed', { skip: MENUBAR.sha256 !== null && 'the app is pinned' }, async () => {
  const { env } = tempHome();
  const r = await runBin(['menubar', 'on'], env);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, MENUBAR_SOON + '\n');
  assert.doesNotMatch(r.stderr, /could not be installed/);
  assert.deepEqual(readSent(env.SAMLIFY_CONNECT_HOME), []);
  assert.equal(fs.existsSync(appDir(env)), false);
});

// ---------- the app: its source and, when built, its text ----------

const SRC = path.join(ROOT, 'menubar');
const swift = () => fs.readdirSync(SRC).filter((f) => f.endsWith('.swift')).map((f) => fs.readFileSync(path.join(SRC, f), 'utf8')).join('\n');

test('the app has no network code and never says tokens', () => {
  const s = swift();
  assert.doesNotMatch(s, /URLSession|NSURLConnection|import Network|CFNetwork|NWConnection|https?:\/\//);
  // What it can show is in its string literals: none says tokens (design tokens in the code are not shown).
  const shown = s.match(/"(?:[^"\\\n]|\\.)*"/g) ?? [];
  assert.ok(shown.length > 30, 'the literals were read');
  assert.deepEqual(shown.filter((x) => /token/i.test(x)), []);
  // It reads only Samlify's own files (device.json only whether it is there), and writes only the login item it is told.
  assert.deepEqual([...s.matchAll(/appendingPathComponent\("([^"]+)"\)/g)].map((m) => m[1]).sort(), ['Library/Application Support/Samlify/connect', 'device.json', 'exclusions.json', 'limits.json', 'meter.json', 'paused', 'usage.json']);
  assert.doesNotMatch(s, /object\(at: dir\.appendingPathComponent\("device\.json"\)/, 'the key file is never read');
});

test('the app stays under 1 MB and near idle: it reads on click and every 60 seconds, not more', () => {
  const s = swift();
  assert.deepEqual([...s.matchAll(/Timer\(timeInterval: (\d+)/g)].map((m) => Number(m[1])), [60]);
  if (!fs.existsSync(BUILT)) return;
  const size = fs.readdirSync(BUILT, { recursive: true }).map((f) => path.join(BUILT, f)).filter((f) => fs.statSync(f).isFile()).reduce((n, f) => n + fs.statSync(f).size, 0);
  assert.ok(size < 1_048_576, `${size} bytes`);
});

const NOW = 1_796_650_000; // seconds
function panel(files, lang = 'en', now = NOW) {
  const { home } = tempHome();
  const dir = path.join(home, 'connect');
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, v] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), typeof v === 'string' ? v : JSON.stringify(v));
  const r = spawnSync(BIN_APP, ['--print', '--dir', dir, '--now', String(now), '--lang', lang], { encoding: 'utf8', env: { ...process.env, TZ: 'Europe/Stockholm' }, timeout: 10_000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim().split('\n');
}
const MS = NOW * 1000;
const win = (used, resetsIn, seenAgo) => ({ used, resets: NOW + resetsIn, at: MS - seenAgo * 1000 });

test('the panel: no files at all, nothing is claimed', { skip: !built && 'the app is not built here' }, () => {
  assert.deepEqual(panel({}), ['Your Claude plan', 'Shows after your next chat.', 'Samlify this week', 'Nothing to show yet. It shows after a day of real building.', 'Not connected: samlify.com/account/connect', 'Pause']);
  assert.deepEqual(panel({}, 'sv'), ['Din Claude-plan', 'Visas efter din nästa chatt.', 'Samlify den här veckan', 'Inget att visa ännu. Det syns efter en dag av riktigt byggande.', 'Inte kopplad: samlify.com/account/connect', 'Pausa']);
});

// "On" only when the hook would run: not paused, connected, the account last answered ok, the exclusion list reads.
const CONNECTED = { 'device.json': '{}', 'usage.json': { access: 'ok', accessAt: MS } };
test('the panel says Samlify is on only when the same local state the hook reads says so; else what the terminal says', { skip: !built && 'the app is not built here' }, () => {
  const st = (files, lang) => panel(files, lang).at(-2);
  assert.equal(st(CONNECTED), 'Samlify is on.');
  assert.equal(st(CONNECTED, 'sv'), 'Samlify är på.');
  assert.equal(st({ ...CONNECTED, 'exclusions.json': { paths: ['/a/b'] } }), 'Samlify is on.', 'some projects off: on elsewhere');
  assert.equal(st({ ...CONNECTED, 'usage.json': { access: 'plan' } }), 'Your Samlify plan is not active: samlify.com/konto');
  assert.equal(st({ ...CONNECTED, 'usage.json': { access: 'plan' } }, 'sv'), 'Din Samlify-plan är inte aktiv: samlify.com/konto');
  assert.equal(st({ ...CONNECTED, 'usage.json': { access: 'removed' } }), 'This computer was removed from your account: samlify.com/account/connect');
  assert.equal(st({ 'usage.json': { access: 'ok' } }), 'Not connected: samlify.com/account/connect');
  // Not known, or the exclusion list does not read (off everywhere): never "on", a neutral line that is true.
  for (const odd of [{ 'device.json': '{}' }, { ...CONNECTED, 'usage.json': 'not json' }, { ...CONNECTED, 'usage.json': { access: 'OK' } },
    { ...CONNECTED, 'exclusions.json': 'not json' }, { ...CONNECTED, 'exclusions.json': { paths: ['relative'] } }, { ...CONNECTED, 'exclusions.json': { paths: [1] } }]) {
    assert.equal(st(odd), 'Not paused.', JSON.stringify(odd));
  }
  assert.equal(st({ 'device.json': '{}' }, 'sv'), 'Inte pausad.');
  assert.equal(st({ ...CONNECTED, paused: '' }), 'Paused: Claude Code runs without Samlify.');
  // The lit dot and the bright mark follow the same state (Panel.swift, main.swift).
  const s = swift();
  assert.match(s, /let on = readings\.state == \.on/);
  assert.match(s, /appearsDisabled = view\.readings\.state != \.on/);
});

test('the panel promises "after a day of real building" only when nothing is measured yet', { skip: !built && 'the app is not built here' }, () => {
  const yet = 'Nothing to show yet. It shows after a day of real building.', week = 'Nothing to show this week.';
  assert.equal(panel({})[3], yet);
  assert.equal(panel({ 'meter.json': { times: 0, measured: 0, at: MS - 1000 } })[3], yet);
  assert.equal(panel({ 'meter.json': { times: 1.05, measured: 3, at: MS - 1000 } })[3], week, 'measured, but small');
  assert.equal(panel({ 'meter.json': { times: 1.05, measured: 3, at: MS - 1000 } }, 'sv')[3], 'Inget att visa den här veckan.');
  assert.equal(panel({ 'meter.json': { times: 2, measured: 3, at: MS - 8 * 86400_000 } })[3], week, 'counted more than 7 days ago');
  assert.equal(panel({ 'meter.json': 'not json' })[3], week, 'a file that does not read promises nothing');
  // Over 20 times is not believed: not shown.
  assert.equal(panel({ 'meter.json': { times: 20.5, measured: 3, at: MS - 1000 } })[3], week);
  assert.equal(panel({ 'meter.json': { times: 20, measured: 3, at: MS - 1000 } })[3], 'Your plan went 20.0 times as far.');
});

test('the panel rounds the result as the terminal does (toFixed), also on an exact half', { skip: !built && 'the app is not built here' }, () => {
  for (const t of [2.25, 2.75, 1.25, 2.15, 2.35, 2.05, 3.45, 1.1, 2.14, 2.96, 19.95]) {
    const l = panel({ 'meter.json': { times: t, measured: 3, at: MS - 1000 } });
    assert.equal(l[3], `Your plan went ${t.toFixed(1)} times as far.`, String(t));
  }
});

test('the panel: the numbers the files hold, rounded as the terminal rounds them', { skip: !built && 'the app is not built here' }, () => {
  const l = panel({ 'limits.json': { five_hour: win(34.45, 7200, 1200), seven_day: win(250, 3 * 86400, 1200) }, 'meter.json': { times: 2.14, measured: 3, at: MS - 3 * 3600_000 } });
  assert.match(l[1], /^These 5 hours: 35 % used\. Resets \d{1,2}:\d{2}\s?[AP]M\. Seen \d{1,2}:\d{2}\s?[AP]M\.$/);
  assert.match(l[2], /^This week: 100 % used\. Resets [A-Z][a-z]{2} /, 'over 100 is shown as 100, as windowsOf does');
  assert.equal(l[4], 'Your plan went 2.1 times as far.');
  assert.match(l[5], /^Counted /);
  const sv = panel({ 'meter.json': { times: 2.14, measured: 3, at: MS - 3 * 3600_000 } }, 'sv');
  assert.equal(sv[3], 'Din plan räckte 2,1 gånger längre.');
});

test('the panel fails closed: stale, odd or future numbers are not shown', { skip: !built && 'the app is not built here' }, () => {
  const no = 'Shows after your next chat.';
  const cases = [
    { five_hour: win(30, -60, 3600) }, // the reset has passed
    { five_hour: win(30, 7200, 9 * 86400) }, // seen more than 8 days ago
    { five_hour: { used: 30, resets: NOW + 7200, at: MS + 3600_000 } }, // seen in the future
    { five_hour: { used: true, resets: NOW + 7200, at: MS - 1000 } }, // not a number
    { five_hour: { used: '30', resets: NOW + 7200, at: MS - 1000 } },
    { five_hour: { used: -1, resets: NOW + 7200, at: MS - 1000 } },
    { five_hour: { used: 30, resets: NOW + 7200.5, at: MS - 1000 } }, // a reset that is not a whole second
    { five_hour: { used: 30, resets: NOW + 7200 } }, // never seen
    'not json',
  ];
  for (const c of cases) assert.equal(panel({ 'limits.json': c })[1], no, JSON.stringify(c));
  // One window known, the other reported but not fresh: each says its own.
  const one = panel({ 'limits.json': { five_hour: win(30, -60, 3600), seven_day: win(12, 86400 * 2, 60) } });
  assert.equal(one[1], `These 5 hours: ${no}`);
  assert.match(one[2], /^This week: 12 % used\./);
  const week = panel({ 'limits.json': { five_hour: win(30, 7200, 60) } });
  assert.match(week[1], /^These 5 hours: 30 % used\./);
  assert.equal(week[2], `This week: ${no}`);

  const nothing = 'Nothing to show this week.';
  assert.equal(panel({ 'meter.json': { times: 2, measured: 0, at: MS - 1000 } })[3], 'Nothing to show yet. It shows after a day of real building.', 'nothing measured');
  for (const m of [
    { times: 1.05, measured: 3, at: MS - 1000 }, // under 1.1 times
    { times: 2, measured: 3, at: MS - 8 * 86400_000 }, // counted more than 7 days ago
    { times: 2, measured: 3, at: MS + 3600_000 }, // counted in the future
    { times: '2', measured: 3, at: MS - 1000 },
    { times: 2, measured: true, at: MS - 1000 },
  ]) assert.equal(panel({ 'meter.json': m })[3], nothing, JSON.stringify(m));
});

// Plans without a five hour limit (the 20x plan: Claude Code reports seven_day only, measured 2 Dec 2026) get no five
// hour row at all; "Shows after your next chat." only when neither window is known (William, 7 Dec 2026).
test('the panel: a plan with only a week window shows no five hour row', { skip: !built && 'the app is not built here' }, () => {
  const ultra = panel({ 'limits.json': { seven_day: win(61, 3 * 86400, 60) } });
  assert.equal(ultra[0], 'Your Claude plan');
  assert.match(ultra[1], /^This week: 61 % used\. Resets /);
  assert.equal(ultra[2], 'Samlify this week');
  assert.deepEqual(ultra.filter((l) => /5 hours|Shows after/.test(l)), []);
  const sv = panel({ 'limits.json': { seven_day: win(61, 3 * 86400, 60), five_hour: null } }, 'sv');
  assert.match(sv[1], /^Den här veckan: 61 % använt\. Nollställs /);
  assert.deepEqual(sv.filter((l) => /5 timmarna|Visas efter/.test(l)), []);
  // A stale week and no five hour window: nothing known, the one line.
  assert.deepEqual(panel({ 'limits.json': { seven_day: win(61, -60, 3600) } }).slice(0, 3), ['Your Claude plan', 'Shows after your next chat.', 'Samlify this week']);
  // The panel draws the same rows as these lines.
  assert.match(swift(), /for \(label, win\) in planRows\(readings, w\)/);
});

test('the panel: paused shows as paused, with resume', { skip: !built && 'the app is not built here' }, () => {
  assert.deepEqual(panel({ paused: '1' }).slice(-2), ['Paused: Claude Code runs without Samlify.', 'Resume']);
  assert.deepEqual(panel({ paused: '1' }, 'sv').slice(-2), ['Pausad: Claude Code körs utan Samlify.', 'Slå på']);
});

test('pause and resume in the panel run the terminal command, and the state shown is the file\'s', { skip: !built && 'the app is not built here' }, () => {
  const s = swift();
  assert.match(s, /p\.arguments = \[cli, verb\]/);
  // The command gets the app's own environment, which holds the login item's CLAUDE_CONFIG_DIR: the same Claude Code.
  assert.match(s, /var env = ProcessInfo\.processInfo\.environment\s*\n\s*env\["SAMLIFY_CONNECT_HOME"\] = dir\.path\s*\n\s*p\.environment = env/);
  assert.match(s, /let verb = view\.readings\.paused \? "resume" : "pause"/);
  assert.match(s, /self\.refresh\(\)\s*\n\s*if !ok \|\| self\.view\.readings\.paused != want/);
});
