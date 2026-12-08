// The Samlify price follows the Claude plan (src/tier.mjs, William 8 Dec 2026): the plan read from three fields of
// Claude Code's config file, unknown for everything else; the paid tier's weekly saving budget, which never limits a
// matching or larger paid tier and fails closed where it can say why; the one line at most once a day on this
// computer's clock; the line once when the Claude plan grows past the paid tier; and, end to end with a STUB claude,
// no save asked for once the budget is reached while recall goes on.
// node --test --test-concurrency=1 test/tier.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PRICING, TIERS, planFromAccount, claudePlan, paidIn, notePaid, paidDue, weekSaving, limitOf, lineOf, onceToday, planChangeLine, saveLimit } from '../src/tier.mjs';
import { readState } from '../src/usage.mjs';
import { startServer, pairedHome, runBin, writeSession, prompt, ROOT } from './helpers.mjs';
import { addHooks } from '../src/install.mjs';
import { updateLibrary } from '../src/library.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-tier-'));
const DAY = 86_400_000;
const NOW = new Date(2026, 11, 8, 12, 0).getTime(); // local noon
const BUDGET = (t) => PRICING.tiers[t].size * PRICING.perSize;
const meter = (saved, at = NOW - 3600_000) => ({ times: 2, measured: 3, used: 1_000_000, without: 1_000_000 + saved, at });

// ---------- detection ----------

test('detection: each plan from the rate limit tier, Pro by its display name, unknown otherwise', () => {
  const cases = [
    [{ planDisplayName: 'Ultra', organizationRateLimitTier: 'default_claude_max_20x', billingType: 'stripe_subscription' }, 'max20x'],
    [{ planDisplayName: 'Max', organizationRateLimitTier: 'default_claude_max_5x' }, 'max5x'],
    [{ planDisplayName: 'Pro', organizationRateLimitTier: 'default_claude_ai' }, 'pro'],
    [{ planDisplayName: 'Pro' }, 'pro'],
    [{ planDisplayName: ' pro ' }, 'pro'],
    // The tier wins over a display name that says otherwise.
    [{ planDisplayName: 'Pro', organizationRateLimitTier: 'default_claude_max_20x' }, 'max20x'],
    // Unknown: a name without a tier, a Max of an unknown size, a tier that is not Max with a name that is not Pro, Pro
    // with a Max tier of a size not known here.
    [{ planDisplayName: 'Ultra' }, 'unknown'],
    [{ planDisplayName: 'Max 20x' }, 'unknown'],
    [{ planDisplayName: 'Pro', organizationRateLimitTier: 'default_claude_max_40x' }, 'unknown'],
    [{ planDisplayName: 'Max' }, 'unknown'],
    [{ organizationRateLimitTier: 'default_claude_max_40x' }, 'unknown'],
    [{ planDisplayName: 'Team', organizationRateLimitTier: 'default_claude_ai' }, 'unknown'],
    [{ organizationRateLimitTier: 'default_claude_ai' }, 'unknown'],
    [{ planDisplayName: 7, organizationRateLimitTier: 20 }, 'unknown'],
    [{ organizationRateLimitTier: '   ', planDisplayName: 'Pro' }, 'pro'],
    [{}, 'unknown'], [null, 'unknown'], [[], 'unknown'], ['max_20x', 'unknown'],
  ];
  for (const [account, want] of cases) assert.equal(planFromAccount(account), want, JSON.stringify(account));
});

test('detection from the file: missing, malformed, no oauthAccount and missing fields are unknown; CLAUDE_CONFIG_DIR is honoured', () => {
  const d = tmp();
  const env = { CLAUDE_CONFIG_DIR: d };
  const f = path.join(d, '.claude.json');
  assert.equal(claudePlan(env), 'unknown', 'missing file');
  fs.writeFileSync(f, '{"oauthAccount": {"planDisplayName": "Ultra", ');
  assert.equal(claudePlan(env), 'unknown', 'malformed JSON');
  fs.writeFileSync(f, JSON.stringify({ projects: {} }));
  assert.equal(claudePlan(env), 'unknown', 'no oauthAccount');
  fs.writeFileSync(f, JSON.stringify({ oauthAccount: null }));
  assert.equal(claudePlan(env), 'unknown', 'oauthAccount null');
  fs.writeFileSync(f, 'null');
  assert.equal(claudePlan(env), 'unknown', 'the file is null');
  fs.writeFileSync(f, JSON.stringify({ oauthAccount: { emailAddress: 'someone@example.com' } }));
  assert.equal(claudePlan(env), 'unknown', 'fields missing');
  fs.writeFileSync(f, JSON.stringify({ oauthAccount: { planDisplayName: 'Ultra', organizationRateLimitTier: 'default_claude_max_20x', billingType: 'stripe_subscription' } }));
  assert.equal(claudePlan(env), 'max20x');
  // Without CLAUDE_CONFIG_DIR: the home folder's .claude.json.
  const home = tmp();
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { planDisplayName: 'Pro' } }));
  const old = process.env.HOME;
  process.env.HOME = home;
  try { assert.equal(claudePlan({}), 'pro'); } finally { process.env.HOME = old; }
  fs.rmSync(f); fs.mkdirSync(f);
  assert.equal(claudePlan(env), 'unknown', 'a folder, not a file');
});

// ---------- the paid tier ----------

// PRICING is the one config; a test that needs another value sets it and puts it back.
function withPricing(patch, fn) {
  const old = { ...PRICING };
  Object.assign(PRICING, patch);
  try { return fn(); } finally { Object.assign(PRICING, old); }
}

test('the paid tier: only a tier the plan check names, cleared by an answer that names none; asked again after an hour', () => {
  const d = tmp();
  assert.equal(paidIn(d), null);
  assert.equal(paidDue(d, NOW), true, 'never asked');
  notePaid({ plan: 'ok', tier: 'max5x' }, d, NOW);
  assert.equal(paidIn(d), 'max5x');
  assert.equal(paidDue(d, NOW + 59 * 60_000), false);
  assert.equal(paidDue(d, NOW + 60 * 60_000), true);
  assert.equal(paidDue(d, NOW - 60_000), true, 'a clock set back asks again');
  for (const answer of [{ plan: 'ok', tier: 'gold' }, { plan: 'ok', tier: 'toString' }, { plan: 'ok' }, null, 'max5x']) {
    notePaid({ plan: 'ok', tier: 'pro' }, d, NOW);
    notePaid(answer, d, NOW);
    assert.equal(paidIn(d), null, JSON.stringify(answer));
  }
  assert.equal(withPricing({ paidWhenUnnamed: 'pro' }, () => paidIn(d)), 'pro', 'the config decides when none is named');
  assert.equal(withPricing({ paidWhenUnnamed: 'gold' }, () => paidIn(d)), null);
});

test('the config: three tiers, sizes that read, William\'s prices of 8 Dec 2026, nothing held back while no tier is named', () => {
  assert.deepEqual(TIERS, ['pro', 'max5x', 'max20x']);
  for (const t of TIERS) {
    assert.ok(Number.isFinite(PRICING.tiers[t].size) && PRICING.tiers[t].size > 0);
  }
  assert.deepEqual(TIERS.map((t) => PRICING.tiers[t].usd), [8, 28, 38]);
  assert.ok(Number.isFinite(PRICING.perSize) && PRICING.perSize > 0);
  assert.equal(PRICING.paidWhenUnnamed, null);
});

// ---------- the budget ----------

test('the week\'s saving reads only from finite numbers under a week old', () => {
  assert.equal(weekSaving(meter(5), NOW), 5);
  assert.equal(weekSaving({ used: 10, without: 4, at: NOW }, NOW), 0, 'a loss is no saving');
  assert.equal(weekSaving(null, NOW), null);
  assert.equal(weekSaving({ times: 0, measured: 0, at: NOW }, NOW), null, 'the count that failed in sync');
  assert.equal(weekSaving({ used: NaN, without: 5, at: NOW }, NOW), null);
  assert.equal(weekSaving({ used: '1', without: 5, at: NOW }, NOW), null);
  assert.equal(weekSaving(meter(5, NOW - 7 * DAY), NOW), null, 'a week old');
  assert.equal(weekSaving(meter(5, NOW + 60_000), NOW), null, 'from the future');
  assert.equal(weekSaving(meter(5), NaN), null);
});

test('a matching or larger paid tier is never held back, whatever the saving or the meter says', () => {
  for (const [claude, paid] of [['pro', 'pro'], ['max5x', 'max5x'], ['max20x', 'max20x'], ['pro', 'max20x'], ['max5x', 'max20x'], ['pro', 'max5x']]) {
    for (const m of [meter(BUDGET('max20x') * 10), null, { used: NaN }]) assert.equal(limitOf({ claude, paid, meter: m, now: NOW }), false, `${claude} on ${paid}`);
  }
});

test('no paid tier: no limit, whatever the plan', () => {
  for (const claude of [...TIERS, 'unknown']) for (const paid of [null, undefined, 'gold']) assert.equal(limitOf({ claude, paid, meter: meter(1e15), now: NOW }), false);
});

test('a larger Claude plan saves up to the paid tier\'s budget, proportional to its size, then stops', () => {
  assert.equal(limitOf({ claude: 'max20x', paid: 'pro', meter: meter(BUDGET('pro') - 1), now: NOW }), false);
  assert.equal(limitOf({ claude: 'max20x', paid: 'pro', meter: meter(BUDGET('pro')), now: NOW }), true);
  assert.equal(limitOf({ claude: 'max20x', paid: 'max5x', meter: meter(BUDGET('pro') * 4), now: NOW }), false, 'Max covers five times Pro');
  assert.equal(limitOf({ claude: 'max20x', paid: 'max5x', meter: meter(BUDGET('max5x')), now: NOW }), true);
  assert.equal(BUDGET('max5x'), 5 * BUDGET('pro'));
  // Fails closed for a known larger plan: no meter, a meter that does not read, a stale one, a budget that does not read.
  for (const m of [null, { used: NaN, without: NaN, at: NOW }, meter(0, NOW - 8 * DAY)]) assert.equal(limitOf({ claude: 'max5x', paid: 'pro', meter: m, now: NOW }), true);
  for (const perSize of [NaN, null, 0, -1, undefined, 'lots']) {
    assert.equal(withPricing({ perSize }, () => limitOf({ claude: 'max5x', paid: 'pro', meter: meter(0), now: NOW })), true, `per size ${perSize}`);
  }
  assert.equal(withPricing({ perSize: Infinity }, () => limitOf({ claude: 'max5x', paid: 'pro', meter: meter(1e15), now: NOW })), false, 'an Infinity budget is no limit');
});

test('an unknown Claude plan is held back only once a saving that reads reached a budget that reads', () => {
  assert.equal(limitOf({ claude: 'unknown', paid: 'pro', meter: meter(BUDGET('pro') - 1), now: NOW }), false);
  assert.equal(limitOf({ claude: 'unknown', paid: 'pro', meter: meter(BUDGET('pro')), now: NOW }), true);
  assert.equal(limitOf({ claude: 'unknown', paid: 'pro', meter: null, now: NOW }), false, 'no saving read, nothing to back a line');
  assert.equal(withPricing({ perSize: NaN }, () => limitOf({ claude: 'unknown', paid: 'pro', meter: meter(1e15), now: NOW })), false);
});

test('the lines: plain, no dash, the named plans only when known', () => {
  assert.equal(lineOf('max20x', 'pro'), "You're on Ultra. Your Samlify plan covers Pro. Upgrade: samlify.com/connect");
  assert.equal(lineOf('unknown', 'max5x'), "This week's saving reached what your Samlify plan covers (Max). Upgrade: samlify.com/connect");
  assert.equal(lineOf('pro', null), null);
  for (const t of [lineOf('max5x', 'pro'), lineOf('unknown', 'pro')]) assert.doesNotMatch(t, new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]|\\b\\d+\\s?x\\b`));
});

// ---------- once a day ----------

test('once a day on this computer\'s clock: 23:59 and 00:01 are two days, 00:01 and 23:59 one', () => {
  const d = tmp();
  const at = (day, h, m) => new Date(2026, 11, day, h, m).getTime();
  assert.equal(onceToday('x', d, at(8, 0, 1)), 'x');
  assert.equal(onceToday('x', d, at(8, 12, 0)), null);
  assert.equal(onceToday('x', d, at(8, 23, 59)), null);
  assert.equal(onceToday('x', d, at(9, 0, 1)), 'x');
  assert.equal(onceToday('x', d, at(9, 0, 2)), null);
  assert.equal(onceToday('x', d, NaN), null);
  assert.equal(onceToday(null, d, at(10, 9, 0)), null);
  assert.equal(onceToday('x', d, at(10, 9, 0)), 'x', 'a line that was not there did not use the day');
  // A note it cannot write: no line (it would come back at every prompt).
  const file = path.join(tmp(), 'not-a-folder');
  fs.writeFileSync(file, '');
  assert.equal(onceToday('x', file, at(10, 9, 0)), null);
});

test('saveLimit: the line once a day while held back, every save stopped meanwhile', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'meter.json'), JSON.stringify(meter(BUDGET('pro'))));
  notePaid({ plan: 'ok', tier: 'pro' }, d, NOW);
  const a = saveLimit({ dir: d, now: NOW, claude: 'max20x' });
  assert.deepEqual(a, { stop: true, line: "You're on Ultra. Your Samlify plan covers Pro. Upgrade: samlify.com/connect" });
  assert.deepEqual(saveLimit({ dir: d, now: NOW + 3600_000, claude: 'max20x' }), { stop: true, line: null });
  assert.equal(saveLimit({ dir: d, now: NOW + DAY, claude: 'max20x' }).line, a.line, 'the next day, once more');
  notePaid({ plan: 'ok', tier: 'max20x' }, d, NOW);
  assert.deepEqual(saveLimit({ dir: d, now: NOW + 2 * DAY, claude: 'max20x' }), { stop: false, line: null });
  notePaid({ plan: 'ok' }, d, NOW);
  assert.deepEqual(saveLimit({ dir: d, now: NOW + 2 * DAY, claude: 'max20x' }), { stop: false, line: null });
  // From the real file in CLAUDE_CONFIG_DIR, through the same day note.
  const c = tmp();
  fs.writeFileSync(path.join(c, '.claude.json'), JSON.stringify({ oauthAccount: { planDisplayName: 'Ultra', organizationRateLimitTier: 'default_claude_max_20x' } }));
  notePaid({ plan: 'ok', tier: 'max5x' }, d, NOW);
  assert.equal(saveLimit({ env: { CLAUDE_CONFIG_DIR: c }, dir: d, now: NOW + 3 * DAY }).stop, false, 'under the Max budget');
});

// ---------- the plan changes ----------

test('a Claude plan that grows past the paid tier: the line once at the next start; other changes say nothing', () => {
  const d = tmp();
  notePaid({ plan: 'ok', tier: 'pro' }, d, NOW);
  assert.equal(planChangeLine({ dir: d, now: NOW, claude: 'pro' }), null, 'the first plan seen is noted, not a change');
  assert.equal(readState(d).claude, 'pro');
  assert.equal(planChangeLine({ dir: d, now: NOW, claude: 'pro' }), null);
  assert.equal(planChangeLine({ dir: d, now: NOW, claude: 'unknown' }), null);
  assert.equal(readState(d).claude, 'pro', 'unknown is not noted');
  assert.equal(planChangeLine({ dir: d, now: NOW, claude: 'max20x' }), "You're on Ultra. Your Samlify plan covers Pro. Upgrade: samlify.com/connect");
  assert.equal(planChangeLine({ dir: d, now: NOW + 60_000, claude: 'max20x' }), null, 'once');
  // Covered by the paid tier, or no paid tier: nothing to say, and the plan is still noted.
  const e = tmp();
  notePaid({ plan: 'ok', tier: 'max20x' }, e, NOW);
  planChangeLine({ dir: e, now: NOW, claude: 'pro' });
  assert.equal(planChangeLine({ dir: e, now: NOW, claude: 'max5x' }), null);
  assert.equal(readState(e).claude, 'max5x');
  notePaid({ plan: 'ok' }, e, NOW);
  assert.equal(planChangeLine({ dir: e, now: NOW, claude: 'max20x' }), null);
  notePaid({ plan: 'ok', tier: 'pro' }, e, NOW);
  assert.equal(planChangeLine({ dir: e, now: NOW, claude: 'pro' }), null, 'a smaller plan');
});

// ---------- end to end: `samlify` with a STUB claude ----------

const SAMLIFY = path.join(ROOT, 'bin', 'samlify.mjs');
const STUB = path.join(ROOT, 'test', 'stub-claude.mjs');
let srv;
before(async () => { srv = await startServer(); srv.save = () => ({ now: true, minTurns: 1, span: { asks: 3, turns: 2, chars: 6000 } }); });
after(async () => { await srv.close(); });

async function session(paid, lines) {
  const h = await pairedHome(srv);
  addHooks({ binPath: path.join(ROOT, 'bin', 'samlify-connect.mjs'), file: path.join(h.env.CLAUDE_CONFIG_DIR, 'settings.json') });
  writeSession(h.env, { lines: [prompt('We fixed the login bug in src/auth/session.js yesterday, the token check was wrong.', Date.now() - DAY)] });
  updateLibrary({ env: h.env, dir: h.env.SAMLIFY_CONNECT_HOME });
  notePaid({ plan: 'ok', tier: paid }, h.env.SAMLIFY_CONNECT_HOME);
  fs.writeFileSync(path.join(h.env.SAMLIFY_CONNECT_HOME, 'meter.json'), JSON.stringify(meter(BUDGET('pro'), Date.now() - 60_000)));
  const work = fs.realpathSync(fs.mkdtempSync(path.join(h.home, 'work-')));
  fs.writeFileSync(path.join(h.env.CLAUDE_CONFIG_DIR, '.claude.json'), JSON.stringify({
    projects: { [work]: { hasTrustDialogAccepted: true } },
    oauthAccount: { planDisplayName: 'Ultra', organizationRateLimitTier: 'default_claude_max_20x', billingType: 'stripe_subscription' },
  }));
  const log = path.join(h.home, 'stub.log'), shown = path.join(h.home, 'shown.log');
  const before = srv.calls.length;
  const child = spawn(process.execPath, [SAMLIFY], { cwd: work, env: { ...process.env, ...h.env, SAMLIFY_CLAUDE_BIN: STUB, STUB_LOG: log, STUB_SHOWN: shown }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const exit = new Promise((r) => child.on('exit', (code) => r(code)));
  for (const line of lines) {
    child.stdin.write(line + '\n');
    const re = new RegExp(`> ${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n[^>][^\\n]*\\n`);
    for (const end = Date.now() + 15000; !re.test(out); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error(`no answer to ${line}:\n${out}`);
  }
  child.stdin.end();
  const code = await exit;
  const said = fs.existsSync(shown) ? fs.readFileSync(shown, 'utf8').trim().split('\n').filter(Boolean) : [];
  const saves = srv.calls.slice(before).filter((c) => c.path === '/account/api/connect/save').length;
  return { code, out, said, saves, launches: fs.readFileSync(log, 'utf8').trim().split('\n').length };
}

const LINES = ['first message of the busy day', 'second message of the busy day', 'Which file did we change for the login bug?'];

test('end to end: Max 20x on a Pro Samlify plan past its budget asks for no save, says so once, and recall goes on', async () => {
  const r = await session('pro', LINES);
  assert.equal(r.code, 0);
  assert.equal(r.saves, 0, 'no save asked for');
  assert.equal(r.launches, 1, 'one session: no save');
  assert.match(r.out, /> Which file did we change for the login bug\?\nsrc\/auth\/session\.js\n/, 'recall on this computer answered it');
  assert.deepEqual(r.said.filter((l) => /Samlify plan/.test(l)), ["You're on Ultra. Your Samlify plan covers Pro. Upgrade: samlify.com/connect"]);
});

test('end to end: the same week on a Max 20x Samlify plan saves as before', async () => {
  const r = await session('max20x', LINES);
  assert.equal(r.code, 0);
  assert.ok(r.saves > 0, 'the save was asked for');
  assert.deepEqual(r.said.filter((l) => /Samlify plan/.test(l)), []);
});

test('ping: the paid tier the plan check names is kept, and an answer without one clears it', async () => {
  const h = await pairedHome(srv);
  // Asked even though the active ping's answer just noted the access as ok: the paid tier has its own hour.
  srv.tier = 'max5x';
  try { assert.equal((await runBin(['ping'], h.env)).status, 0); } finally { srv.tier = undefined; }
  assert.equal(paidIn(h.env.SAMLIFY_CONNECT_HOME), 'max5x');
  const before = srv.calls.length;
  assert.equal((await runBin(['ping'], h.env)).status, 0);
  assert.equal(srv.calls.slice(before).filter((c) => c.path === '/account/api/connect/plan').length, 0, 'not again within the hour');
  const f = path.join(h.env.SAMLIFY_CONNECT_HOME, 'usage.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), paidAt: Date.now() - 2 * 3600_000 }));
  assert.equal((await runBin(['ping'], h.env)).status, 0);
  assert.equal(paidIn(h.env.SAMLIFY_CONNECT_HOME), null, 'the server today names none');
});
