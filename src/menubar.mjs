/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// Samlify in the Mac menu bar (7 December 2026, William: "an icon in the top bar to press and get that usage thing").
// Opt in: setup asks once on a Mac, the answer is kept in `menubar.json` ({ yes, at }) like the saver's, and
// `samlify-connect menubar on|off` changes it. The app (connect/menubar/) is never in this package: `on` fetches it from
// samlify.com, refuses it unless its SHA-256 is the one pinned below, unpacks it into Samlify's own folder and lets it
// add its one login item (`--install`, a launch agent for this user, at the place agentFile says; it says what it did).
// `off` and uninstall take both out again, completely, without needing the app. Nothing here or in the app touches the
// person's model, effort, mode or permission settings. The app has no network code; it reads Samlify's files in this
// folder and runs `samlify-connect pause` or `resume` when asked. Kept this small on purpose: the package has a size
// cap, so writing the login item is the app's work.

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configDir } from './device.mjs';
import { noteSent } from './sent.mjs';
import { baseOf, readCapped } from './update.mjs';
import { USER_AGENT } from './notice.mjs';
import { saverChoice, noteChoice } from './implementer.mjs';

// The signed and notarised app, zipped with ditto, as published at <update base>/<fileOf(sha256)>. sha256 is pinned when
// it is published; until then (null) it is not offered, and `menubar on` says so, installs nothing and sends nothing.
// The file's name holds its own hash, so a new build never takes the name an older Connect asks for.
export const MENUBAR = { sha256: '2f5f72253b6a46cac1e1aeacdd7384bf672e9bc18e942aba10d3b3ff0062476f' };
export const fileOf = (pin) => `samlify-menubar-${pin.slice(0, 16)}.zip`;
export const MENUBAR_ASK = 'Visa Samlify i menyraden? (j/n)\nShow Samlify in the menu bar? (y/n) ';
export const MENUBAR_LATER = 'Senare / Later: samlify-connect menubar on';
export const MENUBAR_SOON = 'Menyradsappen är inte ute än.\nThe menu bar app is not out yet.';
export const MENUBAR_NO = 'Menyradsappen gick inte att installera här.\nThe menu bar app could not be installed here.';
export const MENUBAR_OFF = ['Samlify är borta ur menyraden.', 'Samlify is out of the menu bar.'];
export const MENUBAR_STUCK = 'Menyradsappen är inte helt borta: kör samlify-connect menubar off igen\nThe menu bar app is not fully gone: run samlify-connect menubar off again';

export const appDir = (env = process.env) => path.join(configDir(env), 'menubar');
export const exeOf = (dir) => path.join(dir, 'Samlify Connect.app/Contents/MacOS/Samlify Connect');
// The person's login item belongs to Samlify's own folder. A folder named by SAMLIFY_CONNECT_HOME (tests, a bench) gets
// a login item of its own inside it, under its own label, so it can never take out or repoint the person's.
const LABEL = 'com.samlify.connect.menubar';
export const agentFile = (env = process.env) => (env.SAMLIFY_CONNECT_HOME
  ? path.join(configDir(env), `${LABEL}.${crypto.createHash('sha256').update(configDir(env)).digest('hex').slice(0, 12)}.plist`)
  : path.join(os.homedir(), 'Library/LaunchAgents', `${LABEL}.plist`));
// The answer, kept like the saver's (src/implementer.mjs): true or false once answered, else null.
export const menubarChoice = (env = process.env) => saverChoice(env, 'menubar');
export const noteMenubar = (yes, env = process.env) => noteChoice(yes, env, 'menubar');

// The app published: its hash pinned.
export const menubarOut = (pin = MENUBAR.sha256) => /^[0-9a-f]{64}$/.test(pin);
const fits = (platform, pin) => platform === 'darwin' && menubarOut(pin);
// Whether setup asks: a Mac on macOS 13 or later (Darwin 22; the app's Info.plist asks for it), the app out, and never
// asked before. `menubar on` on an older Mac gets an app that does not start, and says it could not be installed.
export const offerMenubar = ({ env = process.env, platform = process.platform, pin = MENUBAR.sha256, release = os.release() } = {}) => fits(platform, pin) && parseInt(release) >= 22 && menubarChoice(env) === null;

// Takes the login item, the app and the answer out: the login item stopped and its copy of the app with it, any other
// copy of this folder's app stopped too (also when the app's file is gone), then the files. True when none is left.
// `menubar off` notes its no after this; uninstall leaves no answer, so a new setup asks again.
export function menubarOff(env = process.env) {
  const dir = appDir(env), agent = agentFile(env), left = [agent, dir, path.join(configDir(env), 'menubar.json')];
  spawnSync(env.SAMLIFY_LAUNCHCTL || '/bin/launchctl', ['bootout', `gui/${process.getuid?.()}/${path.basename(agent, '.plist')}`]);
  spawnSync('/usr/bin/pkill', ['-f', exeOf(dir)]);
  for (const p of left) try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* counted below */ }
  return !left.some((p) => fs.existsSync(p));
}

// Whether it went in. The pinned hash is the only gate a download passes: anything else (an error page, a cut file) does
// not match it. At most 2 MB is read. An older copy is taken out only once the new one is checked and unpacked. The
// login item gets CLAUDE_CONFIG_DIR when it is set, so pause and resume in the panel act on the same Claude Code.
export async function menubarOn({ env = process.env, cli, node = process.execPath, fetchImpl = globalThis.fetch, pin = MENUBAR.sha256, platform = process.platform } = {}) {
  const dir = appDir(env), next = `${dir}.incoming`, base = baseOf(env);
  try {
    if (!fits(platform, pin) || !base) return false;
    const url = `${base}/${fileOf(pin)}`;
    noteSent(url, null, configDir(env)); // logged first, as every request (sent.mjs): no log line, no request
    const zip = await readCapped(await fetchImpl(url, { headers: { 'user-agent': USER_AGENT }, redirect: 'error', signal: AbortSignal.timeout(3e4) }), 2 ** 21);
    if (crypto.createHash('sha256').update(zip).digest('hex') !== pin) return false;
    fs.rmSync(next, { recursive: true, force: true });
    fs.mkdirSync(next, { recursive: true });
    // The zip inside the incoming folder, so one removal takes every part of a download that did not finish: at the end
    // of this run, or at the start of the next `on` when this one was killed.
    const z = path.join(next, 'z');
    fs.writeFileSync(z, zip);
    if (spawnSync('/usr/bin/ditto', ['-x', '-k', z, next]).status !== 0 || !fs.existsSync(exeOf(next))) return false;
    fs.rmSync(z);
    menubarOff(env);
    fs.renameSync(next, dir);
    const cfg = env.CLAUDE_CONFIG_DIR ? ['--claude-config', env.CLAUDE_CONFIG_DIR] : [];
    if (spawnSync(exeOf(dir), ['--install', '--agent', agentFile(env), '--dir', configDir(env), '--node', node, '--cli', cli, ...cfg], { stdio: 'inherit', timeout: 3e4, env }).status !== 0) {
      menubarOff(env);
      return false;
    }
    noteMenubar(true, env);
    return true;
  } catch { return false; } finally {
    try { fs.rmSync(next, { recursive: true, force: true }); } catch { /* the next on removes it */ }
  }
}
