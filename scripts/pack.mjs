// Builds the package that ships (2 December 2026): one minified bundle of the client (no source maps, no comments except
// the ownership notice: a banner and the /*! */ legal comment esbuild keeps above each module), the two-line `samlify` entry, the closed core (bin/core.min.js), the pty helper without its comment lines, package.json, a short README and the LICENSE.
// Then npm pack. Used by release.mjs and by test/package-secrets.test.mjs, so the test checks what ships.
// node scripts/pack.mjs [outDir]   prints { tgz, bytes, unpacked, sha256, version, contract }
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BANNER = '/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. See LICENSE. */';
// The package's README is short: the repository's README is the long one. The LICENSE is the repository's own file.
const README = (v) => `# Samlify Connect ${v}

Samlify in Claude Code (terminal, VS Code, Cursor). Your chats stay on your computer.

    npx -y -p https://samlify.com/connect/samlify-connect.tgz samlify-connect setup

Then: \`samlify-connect saving\`, \`sent\` (what was sent to Samlify), \`status\`, \`uninstall\`. Needs Node 22+ and Claude Code.

Privacy: samlify.com/privacy. Support: hello@samlify.com. Samlify is not affiliated with Anthropic.
`;

// One pinned esbuild, so the same source builds the same package byte for byte (scripts/verify-release.mjs).
const esbuild = () => ['npx', ['-y', 'esbuild@0.24.0']];

export function build(out = fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-connect-build-'))) {
  const pkgDir = path.join(out, 'package');
  fs.rmSync(pkgDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(pkgDir, 'bin'), { recursive: true });
  const src = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const [bin, pre] = esbuild();
  execFileSync(bin, [...pre, path.join(ROOT, 'bin', 'samlify-connect.mjs'), '--bundle', '--platform=node', '--format=esm', '--target=node22',
    '--minify', '--legal-comments=inline', '--charset=utf8', `--banner:js=${BANNER}`, `--outfile=${path.join(pkgDir, 'bin', 'samlify-connect.mjs')}`], { stdio: ['ignore', 'ignore', 'inherit'] });
  fs.writeFileSync(path.join(pkgDir, 'bin', 'samlify.mjs'), "#!/usr/bin/env node\nglobalThis.samlifyWrap=true;await import('./samlify-connect.mjs');\n", { mode: 0o755 });
  fs.writeFileSync(path.join(pkgDir, 'bin', 'samlify-ext.mjs'), "#!/usr/bin/env node\nglobalThis.samlifyExt=true;await import('./samlify-connect.mjs');\n", { mode: 0o755 });
  fs.chmodSync(path.join(pkgDir, 'bin', 'samlify-connect.mjs'), 0o755);
  // The closed core as it is in the repository, already minified (scripts/build-core.mjs; src/core-box.mjs loads it
  // next to the bundle).
  fs.copyFileSync(path.join(ROOT, 'src', 'core.min.js'), path.join(pkgDir, 'bin', 'core.min.js'));
  // The pty helper without its comment and blank lines, each 4 spaces of indent as 1 (it has no multi-line strings, so
  // no line inside one is lost, and it indents by 4 throughout).
  fs.writeFileSync(path.join(pkgDir, 'bin', 'pty-helper.py'), fs.readFileSync(path.join(ROOT, 'src', 'pty-helper.py'), 'utf8').split('\n')
    .filter((l) => l.trim() && !/^\s*#/.test(l)).map((l) => l.replace(/^(?: {4})+/, (m) => ' '.repeat(m.length / 4))).join('\n') + '\n');
  fs.writeFileSync(path.join(pkgDir, 'README.md'), README(src.version));
  fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(pkgDir, 'LICENSE'));
  const pkg = { name: src.name, version: src.version, description: src.description, license: 'SEE LICENSE IN LICENSE', private: true, type: 'module', engines: src.engines, bin: src.bin, files: ['bin/', 'README.md', 'LICENSE'] };
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
  const json = execFileSync('npm', ['pack', '--json', '--pack-destination', out], { cwd: pkgDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const tgz = path.join(out, JSON.parse(json)[0].filename);
  const data = fs.readFileSync(tgz);
  const contract = execFileSync(process.execPath, [path.join(pkgDir, 'bin', 'samlify-connect.mjs'), 'contract'], { encoding: 'utf8', env: { ...process.env, SAMLIFY_AUTOUPDATE: '0' } }).trim().split(' ');
  if (contract[0] !== src.version) throw new Error(`the bundle says ${contract[0]}, package.json ${src.version}`);
  const unpacked = fs.readdirSync(pkgDir, { recursive: true }).map((f) => path.join(pkgDir, f)).filter((f) => fs.statSync(f).isFile()).reduce((n, f) => n + fs.statSync(f).size, 0);
  return { dir: pkgDir, tgz, bytes: data.length, unpacked, sha256: crypto.createHash('sha256').update(data).digest('hex'), version: src.version, contract: contract[1] };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(build(process.argv[2]), null, 2));
