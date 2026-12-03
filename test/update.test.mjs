/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// Auto-update (src/update.mjs) against a local release server and a test signing key: a good release applies by moving
// the `current` link and nothing outside Samlify's folder changes; a wrong signature, a wrong hash, a downgrade, no
// network, a cut download and a release that needs other hooks all keep the current version; checks are 6 hours apart
// and SAMLIFY_AUTOUPDATE=0 turns them off. node --test --test-concurrency=1 test/update.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { build } from '../scripts/pack.mjs';
import { checkOnce, newerCopy, contractOf, signedOf, pointCurrent, kick, due, untar, compareVersions, readState, tgzUrl, EVERY_MS } from '../src/update.mjs';

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const PUB = publicKey.export({ format: 'jwk' }).x;
const other = crypto.generateKeyPairSync('ed25519').privateKey;
const sign = (m, key = privateKey) => ({ ...m, signature: crypto.sign(null, signedOf(m), key).toString('base64url') });

let pkg, tgz, srv;
const routes = new Map();
const hits = [];
before(async () => {
  pkg = build();
  tgz = fs.readFileSync(pkg.tgz);
  srv = http.createServer((req, res) => {
    hits.push(req.url);
    const r = routes.get(req.url);
    if (!r) { res.writeHead(404); return res.end(); }
    r(res);
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
});
after(() => srv.close());
const base = () => `http://127.0.0.1:${srv.address().port}`;
const serve = (manifest, bytes = tgz) => {
  routes.clear();
  routes.set('/latest.json', (res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(manifest)); });
  routes.set(tgzUrl('', manifest.version), (res) => { res.writeHead(200, { 'content-type': 'application/gzip' }); res.end(bytes); });
};
const good = (over = {}) => sign({ version: pkg.version, sha256: pkg.sha256, contract: contractOf(), ...over });

// An installed 0.3.0 (the layout setup makes) and a Claude Code folder with our hooks, to prove the update leaves it alone.
function installed() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-upd-'));
  const dir = path.join(home, 'connect');
  fs.mkdirSync(path.join(dir, 'app', '0.3.0', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'app', '0.3.0', 'package.json'), '{"name":"@samlify/connect","version":"0.3.0"}');
  pointCurrent(dir, '0.3.0');
  const claude = path.join(home, '.claude');
  fs.mkdirSync(claude);
  const hook = `"node" "${path.join(dir, 'current', 'bin', 'samlify-connect.mjs')}" hook`;
  fs.writeFileSync(path.join(claude, 'settings.json'), JSON.stringify({ model: 'opus', permissions: { allow: [] }, hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: hook, timeout: 12 }] }] } }, null, 2));
  const snapshot = () => fs.readFileSync(path.join(claude, 'settings.json'), 'utf8');
  return { home, dir, root: fs.realpathSync(path.join(dir, 'app', '0.3.0')), before: snapshot(), snapshot };
}
const run = (t, over = {}) => checkOnce({ dir: t.dir, root: t.root, version: '0.3.0', base: base(), publicKey: PUB, env: {}, ...over });
const target = (t) => fs.readlinkSync(path.join(t.dir, 'current'));
const appDirs = (t) => fs.readdirSync(path.join(t.dir, 'app')).sort();

test('a signed, newer release applies: the link moves, the old version stays, the hooks and settings do not change', async () => {
  const t = installed();
  serve(good());
  assert.equal(await run(t), 'updated');
  assert.equal(target(t), path.join('app', pkg.version));
  assert.deepEqual(appDirs(t), ['0.3.0', pkg.version], 'the previous version is kept to go back to, no leftovers');
  const entry = path.join(t.dir, 'current', 'bin', 'samlify-connect.mjs');
  assert.equal(execFileSync(process.execPath, [entry, '--version'], { encoding: 'utf8' }).trim(), pkg.version);
  assert.equal(t.snapshot(), t.before, 'settings.json untouched: no hook, permission or model change');
  assert.equal(readState(t.dir).result, 'updated');
  assert.ok(!fs.existsSync(path.join(t.dir, 'update.lock')));
});

test('a wrong signature keeps the current version and downloads nothing', async () => {
  const t = installed();
  serve(good());
  routes.set('/latest.json', (res) => res.end(JSON.stringify(sign({ version: pkg.version, sha256: pkg.sha256, contract: contractOf() }, other))));
  hits.length = 0;
  assert.equal(await run(t), 'bad-signature');
  assert.deepEqual(hits, ['/latest.json']);
  // A field changed after signing fails too.
  routes.set('/latest.json', (res) => res.end(JSON.stringify({ ...good(), version: '9.9.9' })));
  assert.equal(await run(t, { now: Date.now() + EVERY_MS + 1 }), 'bad-signature');
  assert.equal(target(t), path.join('app', '0.3.0'));
  assert.deepEqual(appDirs(t), ['0.3.0']);
});

test('a wrong hash keeps the current version and leaves nothing behind', async () => {
  const t = installed();
  const bad = Buffer.from(tgz); bad[bad.length - 30] ^= 1;
  serve(good(), bad);
  assert.equal(await run(t), 'bad-hash');
  assert.equal(target(t), path.join('app', '0.3.0'));
  assert.deepEqual(appDirs(t), ['0.3.0']);
});

test('a downgrade or the same version is not applied, nor a version that is not x.y.z', async () => {
  const t = installed();
  serve(good({ version: '0.2.9' }));
  assert.equal(await run(t), 'current');
  serve(good({ version: '0.3.0' }));
  assert.equal(await run(t, { now: Date.now() + EVERY_MS + 1 }), 'current');
  assert.equal(target(t), path.join('app', '0.3.0'));
  assert.equal(compareVersions('0.3.1-beta', '0.3.0'), null);
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
});

test('network down: nothing changes, and the check counts toward the 6 hours', async () => {
  const t = installed();
  const closed = http.createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const port = closed.address().port;
  await new Promise((r) => closed.close(r));
  const now = Date.now();
  assert.equal(await run(t, { base: `http://127.0.0.1:${port}`, now }), 'offline');
  assert.equal(readState(t.dir).lastCheck, now);
  assert.equal(target(t), path.join('app', '0.3.0'));
});

test('a cut download keeps the current version and leaves nothing behind', async () => {
  const t = installed();
  serve(good());
  routes.set(tgzUrl('', pkg.version), (res) => { res.writeHead(200, { 'content-length': String(tgz.length) }); res.write(tgz.subarray(0, tgz.length >> 1)); res.destroy(); });
  assert.match(await run(t), /^(offline|bad-hash)$/);
  assert.equal(target(t), path.join('app', '0.3.0'));
  assert.deepEqual(appDirs(t), ['0.3.0']);
});

test('a release that needs other hooks does not apply itself: the next setup does it', async () => {
  const t = installed();
  serve(good({ contract: '0123456789abcdef' }));
  hits.length = 0;
  assert.equal(await run(t), 'needs-setup');
  assert.deepEqual(hits, ['/latest.json'], 'not even downloaded');
  // A package that says another contract than its manifest is not applied either, and its folder goes.
  serve(good());
  assert.equal(await run(t, { now: Date.now() + EVERY_MS + 1, ask: () => `${pkg.version} 0123456789abcdef` }), 'needs-setup');
  assert.equal(target(t), path.join('app', '0.3.0'));
  assert.deepEqual(appDirs(t), ['0.3.0']);
  assert.equal(t.snapshot(), t.before);
});

test('at most one check in 6 hours, and SAMLIFY_AUTOUPDATE=0 turns it off', async () => {
  const t = installed();
  serve(good({ version: '0.2.0' }));
  const now = Date.now();
  hits.length = 0;
  assert.equal(await run(t, { now }), 'current');
  assert.equal(await run(t, { now: now + EVERY_MS - 1 }), 'not-due');
  assert.equal(hits.length, 1);
  assert.equal(due({ dir: t.dir, now: now + EVERY_MS - 1, env: {} }), false);
  assert.equal(kick({ bin: path.join(t.dir, 'current', 'bin', 'samlify-connect.mjs'), dir: t.dir, env: {}, now: now + 60_000 }), false);
  assert.equal(await run(t, { now: now + EVERY_MS + 1 }), 'current');
  assert.equal(hits.length, 2);
  assert.equal(await run(t, { now: now + 3 * EVERY_MS, env: { SAMLIFY_AUTOUPDATE: '0' } }), 'off');
  assert.equal(due({ dir: t.dir, now: now + 3 * EVERY_MS, env: { SAMLIFY_AUTOUPDATE: '0' } }), false);
  // A last check that is not a number, or lies ahead, does not stop checks for good.
  fs.writeFileSync(path.join(t.dir, 'update.json'), '{"lastCheck":"x"}');
  assert.equal(due({ dir: t.dir, env: {} }), true);
});

test('the package reader takes plain files under package/ only', () => {
  const header = (name, size, type = '0') => {
    const h = Buffer.alloc(512);
    h.write(name, 0); h.write(size.toString(8).padStart(11, '0'), 124); h.write(type, 156);
    return h;
  };
  const tar = (name, type) => (requireGzip(Buffer.concat([header(name, 1, type), Buffer.alloc(512, 'x'), Buffer.alloc(1024)])));
  const requireGzip = (b) => Buffer.from(spawnSync('gzip', ['-c'], { input: b }).stdout);
  assert.throws(() => untar(tar('package/../evil.mjs')), /name/);
  assert.throws(() => untar(tar('/etc/evil')), /name/);
  assert.throws(() => untar(tar('package/bin/link', '2')), /type/);
  assert.equal(untar(tar('package/bin/x.mjs'))[0].name, 'bin/x.mjs');
});

test('a hook of the installed copy starts the check in the background and returns at once; the check fails closed', async () => {
  const t = installed();
  const dest = path.join(t.dir, 'app', '0.3.0');
  fs.rmSync(dest, { recursive: true });
  fs.cpSync(pkg.dir, dest, { recursive: true });
  const json = JSON.parse(fs.readFileSync(path.join(dest, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify({ ...json, version: '0.3.0' }));
  serve(good()); // signed with the test key, not the pinned release key: the real client must refuse it
  hits.length = 0;
  const env = { ...process.env, HOME: t.home, CLAUDE_CONFIG_DIR: path.join(t.home, '.claude'), SAMLIFY_CONNECT_HOME: t.dir, SAMLIFY_UPDATE_URL: base() };
  const started = Date.now();
  const r = spawnSync(process.execPath, [path.join(t.dir, 'current', 'bin', 'samlify-connect.mjs'), 'hook'], { input: '{}', env, encoding: 'utf8', timeout: 10000 });
  assert.equal(r.status, 0);
  assert.ok(Date.now() - started < 3000, 'the hook did not wait for the check');
  for (let i = 0; i < 50 && readState(t.dir).result !== 'bad-signature'; i++) await new Promise((res) => setTimeout(res, 100));
  assert.equal(readState(t.dir).result, 'bad-signature');
  assert.deepEqual(hits, ['/latest.json']);
  assert.equal(target(t), path.join('app', '0.3.0'));
  const s = spawnSync(process.execPath, [path.join(t.dir, 'current', 'bin', 'samlify-connect.mjs'), 'status'], { env: { ...env, SAMLIFY_CLAUDE_BIN: '/nonexistent' }, encoding: 'utf8' });
  assert.match(s.stdout, /\nVersion 0\.3\.0\. Updates: last checked [^,]+, a new version did not verify and was not installed\.\n/);
  const offS = spawnSync(process.execPath, [path.join(t.dir, 'current', 'bin', 'samlify-connect.mjs'), 'status'], { env: { ...env, SAMLIFY_CLAUDE_BIN: '/nonexistent', SAMLIFY_AUTOUPDATE: '0' }, encoding: 'utf8' });
  assert.match(offS.stdout, /Updates: off \(SAMLIFY_AUTOUPDATE=0\)\./);
});

test('setup run from an old npx copy finds the newer signed copy; a bad signature, bad hash or same version gives none', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-newer-'));
  const ask = (over = {}) => newerCopy({ version: '0.3.0', tmpRoot, base: base(), publicKey: PUB, env: {}, dir: tmpRoot, ...over });
  serve(good());
  const got = await ask();
  assert.equal(got.version, pkg.version);
  assert.equal(execFileSync(process.execPath, [got.entry, '--version'], { encoding: 'utf8' }).trim(), pkg.version);
  serve(sign({ version: pkg.version, sha256: pkg.sha256, contract: contractOf() }, other));
  assert.equal(await ask(), null);
  serve(good({ sha256: '0'.repeat(64) }));
  assert.equal(await ask(), null);
  serve(good());
  assert.equal(await ask({ version: pkg.version }), null);
  assert.equal(await ask({ env: { SAMLIFY_AUTOUPDATE: '0' } }), null);
});
