// Setup without a code (3 December 2026): `samlify-connect setup` alone asks the FAKE server for a pairing session,
// opens the browser (a FAKE opener that records the link) at /account/connect/start?pair=<id>, shows the 4 character
// check, asks every 2 seconds, and goes on exactly as with a code once the browser side confirmed. The secret never
// leaves for the browser. No browser: the link is printed. An expired session or a refusal stops with one sentence.
//   node --test --test-concurrency=1 test/setup-browser.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, tempHome, runBin, CODE } from './helpers.mjs';
import { loadDevice } from '../src/device.mjs';

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.close(); });

function fakes(t) {
  const log = path.join(t.home, 'claude-args.log');
  const claude = path.join(t.home, 'fake-claude.sh');
  fs.writeFileSync(claude, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\n`, { mode: 0o755 });
  const links = path.join(t.home, 'opened.txt');
  const browser = path.join(t.home, 'fake-open.sh');
  fs.writeFileSync(browser, `#!/bin/sh\nprintf '%s\\n' "$1" >> "${links}"\n`, { mode: 0o755 });
  return { env: { ...t.env, SAMLIFY_CLAUDE_BIN: claude, SAMLIFY_BROWSER: browser }, links };
}
const until = async (f, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };

test('no code: the browser opens at the pairing link, the check is shown, and after the confirmation setup pairs as with a code', async () => {
  srv.confirmed = false; srv.sessionMode = 'ok'; srv.sessionMs = undefined;
  const t = tempHome();
  const { env, links } = fakes(t);
  // The Claude plan Claude Code wrote on this computer (Ultra): the link names it, and nothing else of the file.
  fs.mkdirSync(t.env.CLAUDE_CONFIG_DIR, { recursive: true });
  fs.writeFileSync(path.join(t.env.CLAUDE_CONFIG_DIR, '.claude.json'), JSON.stringify({ oauthAccount: { organizationRateLimitTier: 'default_claude_max_20x', planDisplayName: 'Ultra', emailAddress: 'someone@example.com', organizationUuid: 'SYNTHETIC-org' } }));
  const run = runBin(['setup', '--engine', srv.url], env);
  assert.ok(await until(() => fs.existsSync(links)), 'the browser was opened');
  const link = fs.readFileSync(links, 'utf8').trim();
  assert.equal(link, `${srv.url}/account/connect/start?pair=${srv.session.pair}&plan=max20x`);
  assert.ok(!/someone|SYNTHETIC-org|example\.com/.test(link), 'nothing else of the file');
  assert.equal(link.includes(srv.session.secret), false, 'the secret stays in the terminal');
  // It waits: a poll or two, nothing paired yet.
  assert.ok(await until(() => srv.calls.some((c) => c.path === '/account/api/connect/session/poll')));
  assert.equal(srv.calls.filter((c) => c.path === '/account/api/connect/pair').length, 0);
  srv.confirmed = true;
  const r = await run;
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Check code: K7QX/);
  assert.match(r.stdout, /Kontrollkod: K7QX/);
  assert.doesNotMatch(r.stdout, /Open this link/, 'the browser opened, so no link is printed');
  assert.equal(r.stdout.includes(srv.session.secret), false);
  assert.equal(srv.paired.code, CODE);
  assert.ok(loadDevice(t.env.SAMLIFY_CONNECT_HOME)?.token, 'paired');
  // Polls span the id and the secret, about every 2 seconds.
  const polls = srv.calls.filter((c) => c.path === '/account/api/connect/session/poll');
  assert.ok(polls.every((c) => c.body.pair === srv.session.pair && c.body.secret === srv.session.secret));
  assert.match(r.stdout, /^Klart: Samlify finns i Claude Code\./m);
});

test('no browser to open: the link is printed, and setup still waits for it; a server clock an hour behind does not end the wait', async () => {
  srv.confirmed = false; srv.sessionMode = 'ok'; srv.sessionMs = undefined; srv.clockSkewMs = -3600_000;
  setTimeout(() => { srv.confirmed = true; }, 4500);
  const t = tempHome();
  const { env } = fakes(t);
  const r = await runBin(['setup', '--engine', srv.url], { ...env, SAMLIFY_BROWSER: path.join(t.home, 'no-such-opener') });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  // No Claude plan on this computer: 'unknown', which samlify.com sells as Pro.
  assert.match(r.stdout, new RegExp(`Open this link: ${srv.url.replace(/[.]/g, '\\.')}/account/connect/start\\?pair=${srv.session.pair}&plan=unknown`));
  srv.clockSkewMs = 0;
});

test('the session runs out: one sentence, exit 1, nothing paired; too many tries: one sentence', async () => {
  srv.confirmed = false; srv.sessionMode = 'ok'; srv.sessionMs = 3000;
  const t = tempHome();
  const { env } = fakes(t);
  const r = await runBin(['setup', '--engine', srv.url], env);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /The link has run out\. Run the command again\./);
  assert.equal(loadDevice(t.env.SAMLIFY_CONNECT_HOME)?.token, undefined);
  srv.sessionMode = 'rate';
  const r2 = await runBin(['setup', '--engine', srv.url], env);
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /Too many tries\. Wait a minute and run the command again\./);
  srv.sessionMode = 'ok'; srv.sessionMs = undefined;
  // A code that is given but malformed is still the usage error, never the browser.
  const r3 = await runBin(['setup', 'nope', '--engine', srv.url], env);
  assert.equal(r3.status, 2);
});
