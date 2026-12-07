/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// Auto-update of the installed copy (2 December 2026). Setup keeps each version in <config>/app/<version> and points
// <config>/current at the one in use; the hooks, the MCP server and the alias run <config>/current/bin/..., so an update
// only adds a folder and moves that one link (an atomic rename). The previous version stays, to go back to.
//
// At most once every 6 hours a detached child reads <base>/latest.json: { version, sha256, contract, signature }, the
// signature Ed25519 over signedOf() with the release key pinned below. Anything that does not verify keeps the current
// version: a wrong signature, a wrong hash, a version that is not newer, a cut download, a package that does not say the
// same version and contract. The contract is what the installed copy has granted outside its own folder (the hooks, the
// MCP server, the alias, the addresses it talks to): when a new version needs another one it does not apply itself, and
// the next `setup` does it. An update never writes outside <config>, so it never adds a hook, a permission or a host, and
// never touches a model, effort, mode or permission setting. SAMLIFY_AUTOUPDATE=0 turns it off.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { configDir } from './device.mjs';
import { HOOKS } from './install.mjs';
import { READER_TEXT } from './reader.mjs';
import { DEFAULT_ENGINE, assertSecureAddress } from './engine.mjs';
import { USER_AGENT } from './notice.mjs';
import { noteSent } from './sent.mjs';

export const UPDATE_BASE = 'https://samlify.com/connect';
// Ed25519 public key, raw 32 bytes in base64url. The private key is only in the login keychain of Samlify's release Mac.
export const RELEASE_KEY = 'j9bSGurE2heNYZvVLEmwKErD_TfYkUqEHm0i2kzWpBo';
export const EVERY_MS = 6 * 3600_000;
export const ENTRY = 'bin/samlify-connect.mjs';
export const PACKAGE_NAME = '@samlify/connect';
const MAX_MANIFEST = 4096;
const MAX_TGZ = 2 * 1024 * 1024;
const LOCK_STALE_MS = 10 * 60_000;

// A GET to Samlify, written to the log of what is sent first (sent.mjs): no log line, no request (it throws).
const logged = (fetchImpl, dir) => (url, opts) => { noteSent(url, null, dir); return fetchImpl(url, opts); };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
// What setup granted outside Samlify's folder. The status line and the editors' launcher came after 0.3.9 (2 Dec 2026): a
// copy from before them does not update itself into needing them; the next setup adds them.
export const contractOf = () => sha256(JSON.stringify({ hooks: HOOKS, mcp: 'mcp', entry: ENTRY, alias: 'bin/samlify.mjs', statusLine: 'status-line', editors: 'bin/samlify-ext.mjs', agent: READER_TEXT, hosts: [DEFAULT_ENGINE, UPDATE_BASE] })).slice(0, 16);
export const signedOf = (m) => Buffer.from(`samlify-connect-release-v1\n${m.version}\n${m.sha256}\n${m.contract}`, 'utf8');
export const tgzUrl = (base, version) => `${base}/samlify-connect-${version}.tgz`;

// -1, 0 or 1; null when either is not a plain x.y.z (then nothing is newer).
export function compareVersions(a, b) {
  const p = (v) => (/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(String(v)) ? String(v).split('.').map(Number) : null);
  const x = p(a), y = p(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

export function verifyManifest(m, publicKey = RELEASE_KEY) {
  if (!m || typeof m !== 'object') return false;
  if (compareVersions(m.version, '0.0.0') === null || !/^[0-9a-f]{64}$/.test(String(m.sha256)) || !/^[0-9a-f]{16}$/.test(String(m.contract)) || !/^[A-Za-z0-9_-]{80,90}$/.test(String(m.signature))) return false;
  try {
    const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' });
    return crypto.verify(null, signedOf(m), key, Buffer.from(m.signature, 'base64url'));
  } catch { return false; }
}

const stateFile = (dir) => path.join(dir, 'update.json');
export function readState(dir = configDir()) {
  try { const s = JSON.parse(fs.readFileSync(stateFile(dir), 'utf8')); return s && typeof s === 'object' ? s : {}; } catch { return {}; }
}
function writeState(dir, s) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${stateFile(dir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
  fs.renameSync(tmp, stateFile(dir));
}

export const off = (env = process.env) => env.SAMLIFY_AUTOUPDATE === '0';
// Due when no check is on record or the last one is 6 hours old. A time that is not a number, or lies ahead, is due.
export function due({ dir = configDir(), now = Date.now(), env = process.env } = {}) {
  if (off(env)) return false;
  const last = Number(readState(dir).lastCheck);
  return !(Number.isFinite(last) && last <= now && now - last < EVERY_MS);
}

// The package root this entry point belongs to, when it is the copy <config>/current points at; otherwise null (npx's
// cache, a development checkout): only the installed copy updates itself.
export function installedRoot(bin, dir = configDir()) {
  try {
    const root = path.resolve(path.dirname(fs.realpathSync(bin)), '..');
    return fs.realpathSync(path.join(dir, 'current')) === root ? root : null;
  } catch { return null; }
}

// Points <config>/current at app/<version> with one rename, so a hook never sees it missing.
export function pointCurrent(dir, version) {
  const tmp = path.join(dir, `.current-${process.pid}-${Date.now()}`);
  const win = process.platform === 'win32';
  fs.symlinkSync(win ? path.join(dir, 'app', version) : path.join('app', version), tmp, win ? 'junction' : undefined);
  fs.renameSync(tmp, path.join(dir, 'current'));
}

// What hooks and the MCP server run: a stat, and once in 6 hours a detached child. Never waits, never throws.
export function kick({ bin, dir = configDir(), env = process.env, now = Date.now() } = {}) {
  try {
    if (!due({ dir, now, env }) || !installedRoot(bin, dir)) return false;
    const child = spawn(process.execPath, [bin, 'update-check'], { detached: true, stdio: 'ignore', env });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch { return false; }
}

// A .tgz of plain files under package/ only: no links, no absolute or parent paths. [{ name, data }].
export function untar(gz) {
  const buf = zlib.gunzipSync(gz, { maxOutputLength: 8 * MAX_TGZ });
  const files = [];
  const str = (b) => b.toString('utf8').replace(/\0.*$/s, '');
  for (let off = 0; off + 512 <= buf.length;) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const size = parseInt(str(h.subarray(124, 136)).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    const prefix = str(h.subarray(345, 500));
    const name = (prefix ? prefix + '/' : '') + str(h.subarray(0, 100));
    if (!Number.isFinite(size) || size < 0 || off + 512 + size > buf.length) throw new Error('cut');
    const data = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x' || type === 'g' || type === '5') continue;
    if (type !== '0') throw new Error('type');
    const rel = name.replace(/^package\//, '');
    if (!name.startsWith('package/') || !/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(rel) || rel.split('/').some((s) => s === '..' || s === '.')) throw new Error('name');
    files.push({ name: rel, data: Buffer.from(data) });
  }
  return files;
}

export async function readCapped(res, cap) {
  if (Number(res.headers.get('content-length')) > cap) throw new Error('big');
  const b = Buffer.from(await res.arrayBuffer());
  if (b.length > cap) throw new Error('big');
  return b;
}

function lock(dir) {
  const p = path.join(dir, 'update.lock');
  try { fs.mkdirSync(p); return p; } catch (err) {
    if (err?.code !== 'EEXIST') return null;
    try { if (Date.now() - fs.statSync(p).mtimeMs < LOCK_STALE_MS) return null; fs.rmSync(p, { recursive: true, force: true }); fs.mkdirSync(p); return p; } catch { return null; }
  }
}

// Asks the new copy itself which version and contract it is (it is signed and hashed by now).
const askCopy = (entry) => spawnSync(process.execPath, [entry, 'contract'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, SAMLIFY_AUTOUPDATE: '0' } }).stdout?.trim() ?? '';

// One check. Returns what happened; only 'updated' changes what runs.
export async function checkOnce({ dir = configDir(), root, version, base = UPDATE_BASE, publicKey = RELEASE_KEY, fetchImpl = globalThis.fetch, now = Date.now(), env = process.env, ask = askCopy } = {}) {
  if (off(env)) return 'off';
  if (!root || !due({ dir, now, env })) return 'not-due';
  const get = logged(fetchImpl, dir);
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true, mode: 0o700 });
  const held = lock(dir);
  if (!held) return 'busy';
  let incoming = null;
  const finish = (result, extra = {}) => { try { writeState(dir, { lastCheck: now, result, ...extra }); } catch { /* the next start checks again */ } return result; };
  try {
    try { writeState(dir, { ...readState(dir), lastCheck: now, result: 'checking' }); } catch { return 'no-state'; }
    let m;
    try {
      const res = await get(`${base}/latest.json`, { headers: { 'user-agent': USER_AGENT }, redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!res.ok) return finish('offline');
      m = JSON.parse((await readCapped(res, MAX_MANIFEST)).toString('utf8'));
    } catch { return finish('offline'); }
    if (!verifyManifest(m, publicKey)) return finish('bad-signature');
    const order = compareVersions(m.version, version);
    if (order === null || order <= 0) return finish('current', { latest: m.version });
    if (m.contract !== contractOf()) return finish('needs-setup', { latest: m.version });
    let tgz;
    try {
      const res = await get(tgzUrl(base, m.version), { headers: { 'user-agent': USER_AGENT }, redirect: 'error', signal: AbortSignal.timeout(30000) });
      if (!res.ok) return finish('offline');
      tgz = await readCapped(res, MAX_TGZ);
    } catch { return finish('offline'); }
    if (sha256(tgz) !== m.sha256) return finish('bad-hash', { latest: m.version });
    incoming = path.join(dir, 'app', `.incoming-${process.pid}-${now}`);
    try {
      for (const f of untar(tgz)) {
        const to = path.join(incoming, f.name);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, f.data, { mode: /^bin\/.*\.mjs$/.test(f.name) ? 0o755 : 0o644 });
      }
      const pkg = JSON.parse(fs.readFileSync(path.join(incoming, 'package.json'), 'utf8'));
      if (pkg.name !== PACKAGE_NAME || pkg.version !== m.version) throw new Error('package');
    } catch { return finish('bad-package', { latest: m.version }); }
    if (ask(path.join(incoming, ENTRY)) !== `${m.version} ${contractOf()}`) return finish('needs-setup', { latest: m.version });
    const final = path.join(dir, 'app', m.version);
    fs.rmSync(final, { recursive: true, force: true });
    fs.renameSync(incoming, final);
    incoming = null;
    pointCurrent(dir, m.version);
    // Keep the one in use and the one before it; older ones and leftovers go.
    for (const e of fs.readdirSync(path.join(dir, 'app'))) {
      if (e === m.version || e === path.basename(root)) continue;
      if (e.startsWith('.incoming-') && now - fs.statSync(path.join(dir, 'app', e)).mtimeMs < LOCK_STALE_MS) continue;
      fs.rmSync(path.join(dir, 'app', e), { recursive: true, force: true });
    }
    return finish('updated', { from: version, latest: m.version });
  } catch {
    return finish('failed');
  } finally {
    if (incoming) fs.rmSync(incoming, { recursive: true, force: true });
    fs.rmSync(held, { recursive: true, force: true });
  }
}

// npx keeps the first copy it fetched from a URL and runs it again on the next `npx -p <url>` (2 Dec 2026: William ran
// setup a second time and got 0.3.2 while 0.3.4 was live). So setup first asks for the signed latest; when it is newer it
// unpacks that copy into a temp folder and returns its entry point, and setup runs that instead. Any failure: null, and
// the copy in hand goes on. Nothing in Claude Code or the shell is touched here.
export async function newerCopy({ version, tmpRoot, base = UPDATE_BASE, publicKey = RELEASE_KEY, fetchImpl = globalThis.fetch, env = process.env, dir = configDir(env) } = {}) {
  if (off(env)) return null;
  const get = logged(fetchImpl, dir);
  try {
    const res = await get(`${base}/latest.json`, { headers: { 'user-agent': USER_AGENT }, redirect: 'error', signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const m = JSON.parse((await readCapped(res, MAX_MANIFEST)).toString('utf8'));
    if (!verifyManifest(m, publicKey)) return null;
    const order = compareVersions(m.version, version);
    if (order === null || order <= 0) return null;
    const t = await get(tgzUrl(base, m.version), { headers: { 'user-agent': USER_AGENT }, redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!t.ok) return null;
    const tgz = await readCapped(t, MAX_TGZ);
    if (sha256(tgz) !== m.sha256) return null;
    const files = untar(tgz);
    const into = fs.mkdtempSync(path.join(tmpRoot, 'samlify-connect-'));
    for (const f of files) {
      const to = path.join(into, f.name);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, f.data, { mode: /^bin\/.*\.mjs$/.test(f.name) ? 0o755 : 0o644 });
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(into, 'package.json'), 'utf8'));
    if (pkg.name !== PACKAGE_NAME || pkg.version !== m.version) { fs.rmSync(into, { recursive: true, force: true }); return null; }
    return { entry: path.join(into, ENTRY), root: into, version: m.version };
  } catch { return null; }
}

// The two lines `status` prints about updates.
export function statusLines({ version, bin, dir = configDir(), env = process.env }) {
  const s = readState(dir);
  let sv, en;
  if (off(env)) { sv = 'avstängda (SAMLIFY_AUTOUPDATE=0)'; en = 'off (SAMLIFY_AUTOUPDATE=0)'; }
  else if (!installedRoot(bin, dir)) { sv = 'gäller bara den installerade kopian (kör setup)'; en = 'only for the installed copy (run setup)'; }
  else if (!Number.isFinite(Number(s.lastCheck))) { sv = 'inte kollade än'; en = 'not checked yet'; }
  else {
    const at = new Date(Number(s.lastCheck)).toLocaleString('sv-SE');
    const r = {
      current: ['senaste versionen', 'up to date'],
      updated: [`uppdaterad till ${s.latest}, gäller nya sessioner`, `updated to ${s.latest}, for new sessions`],
      'needs-setup': [`${s.latest} finns, kör setup igen för den`, `${s.latest} is out, run setup again for it`],
      offline: ['gick inte att nå', 'could not be reached'],
      checking: ['en kontroll påbörjades', 'a check was started'],
    }[s.result] ?? ['en ny version gick inte att verifiera och installerades inte', 'a new version did not verify and was not installed'];
    sv = `senast kollat ${at}, ${r[0]}`; en = `last checked ${at}, ${r[1]}`;
  }
  return [`Version ${version}. Uppdateringar: ${sv}.`, `Version ${version}. Updates: ${en}.`];
}

// The base address: https, or http only to this computer (tests). SAMLIFY_UPDATE_URL never changes the pinned key.
export function baseOf(env = process.env) {
  const b = String(env.SAMLIFY_UPDATE_URL || UPDATE_BASE).replace(/\/+$/, '');
  if (!/^https?:\/\//.test(b)) return null;
  try { assertSecureAddress(b); return b; } catch { return null; }
}
