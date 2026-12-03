// Checks that the package samlify.com serves is the one this repository builds (3 December 2026). Node only, no
// dependencies, nothing sent but two downloads from samlify.com.
//   1. latest.json: its Ed25519 signature must hold under the release key in src/update.mjs (the same check the
//      installed program makes before it updates itself).
//   2. The package: its SHA-256 must be the one the signed latest.json names.
//   3. This checkout, built with scripts/pack.mjs: every file in it must be byte for byte the file in the package.
//   4. The closed core (bin/core.min.js, the one file shipped without its source): its SHA-256, and that it is the
//      src/core.min.js of this checkout.
//   5. With --installed: the copy on this computer (Samlify's folder, `current`) must be the same files too.
// node scripts/verify-release.mjs [--installed] [--base https://samlify.com/connect]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { configDir } from '../src/device.mjs';
import { UPDATE_BASE, RELEASE_KEY, verifyManifest, tgzUrl, untar } from '../src/update.mjs';
import { build } from './pack.mjs';

const args = process.argv.slice(2);
const at = args.indexOf('--base');
const base = (at >= 0 ? args[at + 1] : UPDATE_BASE).replace(/\/+$/, '');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
let failed = false;
const say = (ok, line) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${line}`); if (!ok) failed = true; };

const manifest = await (await fetch(`${base}/latest.json`, { redirect: 'error' })).json();
say(verifyManifest(manifest, RELEASE_KEY), `latest.json is signed by Samlify's release key (version ${manifest.version}, key ${RELEASE_KEY})`);
const tgz = Buffer.from(await (await fetch(tgzUrl(base, manifest.version), { redirect: 'error' })).arrayBuffer());
say(sha(tgz) === manifest.sha256, `the package's SHA-256 is ${sha(tgz)}, latest.json says ${manifest.sha256}`);

const files = (list) => new Map(list.map((f) => [f.name, sha(f.data)]));
const released = files(untar(tgz));
const local = build();
say(local.version === manifest.version, `this checkout is version ${local.version}, the release is ${manifest.version}`);
const mine = files(untar(fs.readFileSync(local.tgz)));
const compare = (label, a, b) => {
  const names = [...new Set([...a.keys(), ...b.keys()])].sort();
  const off = names.filter((n) => a.get(n) !== b.get(n));
  say(off.length === 0, off.length ? `${label}: these files differ: ${off.join(', ')}` : `${label}: all ${names.length} files are identical`);
};
compare('built from this checkout vs. the release', mine, released);
if (local.sha256 === manifest.sha256) console.log('     (the whole package is byte for byte the same too)');
// The closed core: the one file whose source is not here. The released one must be the one in this checkout.
const coreSha = released.get('bin/core.min.js');
const mineCore = fs.existsSync(new URL('../src/core.min.js', import.meta.url)) ? sha(fs.readFileSync(new URL('../src/core.min.js', import.meta.url))) : null;
say(!!coreSha && coreSha === mineCore, `the closed core bin/core.min.js: SHA-256 ${coreSha ?? 'missing'}${coreSha === mineCore ? ', the same as src/core.min.js here' : `, src/core.min.js here is ${mineCore}`}`);

if (args.includes('--installed')) {
  const root = path.join(configDir(), 'current');
  const walk = (d, rel = '') => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), path.join(rel, e.name)) : [{ name: path.join(rel, e.name), data: fs.readFileSync(path.join(d, e.name)) }]));
  try { compare(`installed at ${root} vs. the release`, files(walk(root)), released); } catch { say(false, `no installed copy at ${root}`); }
}
console.log(failed ? '\nSomething did not match. Do not trust this copy; tell hello@samlify.com.' : '\nAll checks hold.');
process.exitCode = failed ? 1 : 0;
