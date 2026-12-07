// The one command (`samlify-connect setup <code>`), against the FAKE server and a FAKE `claude` that records what it was
// asked: it pairs with a signed request, adds the MCP server through Claude Code's CLI and the two hooks, builds the
// history library on this computer once and sends none of it, and says what it did; a wrong code, a plan that is not active, or no Claude Code each stop it with one
// plain sentence. `uninstall` takes it out again. node --test --test-concurrency=1 test/setup.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, tempHome, writeSession, prompt, runBin, CODE, BIN } from './helpers.mjs';
import { libraryFile, searchLibrary } from '../src/library.mjs';
import { loadDevice } from '../src/device.mjs';

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.close(); });

function withFakeClaude(t) {
  const log = path.join(t.home, 'claude-args.log');
  const bin = path.join(t.home, 'fake-claude.sh');
  fs.writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\n`, { mode: 0o755 });
  return { env: { ...t.env, SAMLIFY_CLAUDE_BIN: bin }, log };
}

test('setup: paired, MCP server and hooks added, the library built here and nothing of it sent, said in Swedish and English', async () => {
  const t = tempHome();
  const { env, log } = withFakeClaude(t);
  writeSession(env, { lines: [prompt('Move the staging database to eu-north-1 on Friday.', Date.now() - 3600_000)] });
  const r = await runBin(['setup', CODE.toLowerCase(), '--engine', srv.url], env);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Klart: Samlify finns i Claude Code\./m);
  // Since 2 Dec 2026 setup routes claude through Samlify by default, with no question, and says how to undo it.
  assert.match(r.stdout, /type claude as usual\. Undo: samlify-connect uninstall\./);
  assert.match(r.stdout, /\nDone: Samlify is in Claude Code\./);
  assert.match(r.stdout, /Your chats stay on this computer\./);
  const d = loadDevice(env.SAMLIFY_CONNECT_HOME);
  assert.ok(d.token && d.pairedAt > 0 && d.engine === srv.url);
  assert.equal(srv.paired.deviceKey, d.deviceKey, 'only the public key was sent');
  assert.doesNotMatch(JSON.stringify(srv.paired), /PRIVATE/);
  assert.equal((fs.statSync(path.join(env.SAMLIFY_CONNECT_HOME, 'device.json')).mode & 0o777).toString(8), '600');
  assert.match(fs.readFileSync(log, 'utf8'), /^mcp add-json --scope user samlify \{"type":"stdio","command":"[^"]+","args":\["[^"]+samlify-connect\.mjs","mcp"\]\}$/m);
  const s = JSON.parse(fs.readFileSync(path.join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
  // What Claude Code starts is the copy in the device's own folder, not npm's cache (which can be cleaned away).
  // Hooks and the MCP server run it through the link `current`, so an update moves the link and never the hooks.
  const version = JSON.parse(fs.readFileSync(path.join(BIN, '../../package.json'), 'utf8')).version;
  assert.ok(fs.existsSync(path.join(env.SAMLIFY_CONNECT_HOME, 'app', version, 'bin', 'samlify-connect.mjs')));
  assert.equal(fs.readlinkSync(path.join(env.SAMLIFY_CONNECT_HOME, 'current')), path.join('app', version));
  const copy = path.join(env.SAMLIFY_CONNECT_HOME, 'current', 'bin', 'samlify-connect.mjs');
  assert.ok(fs.existsSync(copy));
  assert.ok(s.hooks.UserPromptSubmit[0].hooks[0].command.includes(`"${copy}" hook`));
  assert.ok(fs.readFileSync(log, 'utf8').includes(JSON.stringify(copy)));
  assert.ok(s.hooks.SessionEnd[0].hooks[0].command.endsWith(' sync'));
  // The reader (src/reader.mjs): its own agent file, never a model in the settings.
  const agent = path.join(env.CLAUDE_CONFIG_DIR, 'agents', 'samlify-reader.md');
  assert.match(fs.readFileSync(agent, 'utf8'), /^model: haiku$/m);
  assert.equal(s.model, undefined);
  assert.equal(srv.history.length, 0, 'no history was sent');
  assert.doesNotMatch(JSON.stringify(srv.calls), /staging|eu-north-1/);
  assert.equal(searchLibrary('staging database eu-north-1', { env, dir: env.SAMLIFY_CONNECT_HOME }).length, 1, 'the library on this computer has it');
  const u = await runBin(['uninstall'], env);
  assert.equal(u.status, 0);
  assert.match(u.stdout, /The library on this computer is deleted\./);
  assert.ok(!fs.existsSync(libraryFile(env.SAMLIFY_CONNECT_HOME)), 'uninstall deletes the library on this computer');
  // One remove before setup's add (an older copy goes first, note N3) and one from uninstall.
  assert.equal(fs.readFileSync(log, 'utf8').match(/^mcp remove --scope user samlify$/gm).length, 2);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8')).hooks, {});
  assert.ok(!fs.existsSync(agent), 'uninstall takes the reader out');
});

// Review round 0 of cloud/sec-connect-term, note N3: Claude Code answers "already exists" to a second add-json, so an
// upgrade kept the old copy's MCP server while the hooks moved to the new copy.
test('setup over an older copy: the MCP server Claude Code keeps is the new copy', async () => {
  const t = tempHome();
  const state = path.join(t.home, 'claude-mcp.txt');
  const bin = path.join(t.home, 'stateful-claude.sh');
  fs.writeFileSync(state, '{"command":"node","args":["/old/app/0.2.0/bin/samlify-connect.mjs","mcp"]}');
  fs.writeFileSync(bin, `#!/bin/sh
if [ "$1 $2" = "mcp remove" ]; then rm -f "${state}"; exit 0; fi
if [ "$1 $2" = "mcp add-json" ]; then if [ -f "${state}" ]; then echo 'MCP server samlify already exists' >&2; exit 1; fi; printf '%s' "$6" > "${state}"; fi
`, { mode: 0o755 });
  const env = { ...t.env, SAMLIFY_CLAUDE_BIN: bin };
  const r = await runBin(['setup', CODE, '--engine', srv.url], env);
  assert.equal(r.status, 0, r.stderr);
  const copy = path.join(env.SAMLIFY_CONNECT_HOME, 'current', 'bin', 'samlify-connect.mjs');
  assert.deepEqual(JSON.parse(fs.readFileSync(state, 'utf8')).args, [copy, 'mcp']);
});

test('a code that is not one, a wrong code, an http address and no Claude Code each stop it plainly', async () => {
  const t = tempHome();
  const { env } = withFakeClaude(t);
  assert.equal((await runBin(['setup', 'nope', '--engine', srv.url], env)).status, 2);
  const wrong = await runBin(['setup', 'ZZZZ-ZZZZ', '--engine', srv.url], env);
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /The code did not work\. Get a new one at samlify.com\/account\/connect\./);
  assert.equal((await runBin(['setup', CODE, '--engine', 'http://samlify.example'], env)).status, 2, 'http only to this computer');
  const none = await runBin(['setup', CODE, '--engine', srv.url], { ...t.env, SAMLIFY_CLAUDE_BIN: path.join(t.home, 'no-such-claude') });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /This computer is connected, but Claude Code was not found/);
});
