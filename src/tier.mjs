/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The Samlify price follows the person's Claude plan (William, 8 December 2026): nobody picks a tier.
//   - The Claude plan is read on this computer from Claude Code's own config file (CLAUDE_CONFIG_DIR/.claude.json or
//     ~/.claude.json): oauthAccount's organizationRateLimitTier and planDisplayName, nothing else of the file, no token,
//     no keychain. Anything that does not read as a known plan is 'unknown', never a guess.
//   - The paid Samlify tier is what Samlify's plan check names (notePaid). The server names none yet: then
//     PRICING.paidWhenUnnamed decides, and while that is null nothing is held back.
//   - A Claude plan larger than the paid tier keeps saving up to the paid tier's weekly saving budget; past it no save
//     is asked for until the week's saving is under it again, and one line says why, at most once a day. A matching or
//     larger paid tier is never held back. Recall never is.
// Kept in usage.json with the other notes of the account: paid, paidAt, claude (the plan at the last start), day (the
// local day the line was last shown).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configDir } from './device.mjs';
import { localDay } from './history.mjs';
import { readState, noteState, updateState, due } from './usage.mjs';

// ---------- the one config: prices decided by William (8 Dec 2026), budgets unmeasured ----------
export const PRICING = {
  // size: the Claude plan's usage next to Pro's (Anthropic sells Max at five and twenty times Pro).
  // usd: the monthly price in US dollars, decided by William on 8 December 2026. Nothing here charges: Stripe is untouched.
  // name: as Claude shows the plan (William, 8 Dec 2026): Pro, Max, Ultra (the twenty times tier). Never a number with
  // an x after it: test/saving.test.mjs refuses that in the client, and that check stays as it is.
  tiers: { pro: { name: 'Pro', size: 1, usd: 8 }, max5x: { name: 'Max', size: 5, usd: 28 }, max20x: { name: 'Ultra', size: 20, usd: 38 } },
  // UNMEASURED: the weekly saving one unit of size covers, in the meter's unit (saving.mjs WEIGHT: tokens weighted by
  // price, last 7 days). A proposal kept by William on 8 Dec 2026, not a measurement: Pro 100M, Max 500M, Ultra
  // 2,000M. It only matters once the server names a paid tier.
  perSize: 100_000_000,
  // The paid tier when the plan check names none (every answer today, and pilot grants): null, no limit (William,
  // 8 Dec 2026).
  paidWhenUnnamed: null,
};

export const TIERS = Object.keys(PRICING.tiers);
const isTier = (t) => TIERS.includes(t);
const num = (v) => typeof v === 'number' && Number.isFinite(v);

// ---------- the Claude plan ----------

// The rate limit tier decides when there is one (measured 8 Dec 2026: planDisplayName 'Ultra' with
// 'default_claude_max_20x'); then only the display name 'Pro' makes another tier Pro. Everything else is 'unknown'.
const low = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
// Reads these two fields of the account and nothing else.
export function planFromAccount(a) {
  const tier = low(a?.organizationRateLimitTier), name = low(a?.planDisplayName);
  if (/(^|_)max_20x$/.test(tier)) return 'max20x';
  if (/(^|_)max_5x$/.test(tier)) return 'max5x';
  return name === 'pro' && !tier.includes('max') ? 'pro' : 'unknown';
}

// A missing file, JSON that does not parse, or no oauthAccount: 'unknown'.
export function claudePlan(env = process.env) {
  try { return planFromAccount(JSON.parse(fs.readFileSync(path.join(env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json'), 'utf8')).oauthAccount); } catch { return 'unknown'; }
}

// ---------- the paid tier ----------

// From the plan check's 2xx answer ({ plan: 'ok', tier }): kept only when it is a tier; an answer naming none clears it.
// Asked hourly on its own clock: every other answer notes the access as ok, so the plan check alone rarely asks.
export const notePaid = (answer, dir = configDir(), now = Date.now()) => noteState(dir, { paid: isTier(answer?.tier) ? answer.tier : null, paidAt: now });
export const paidDue = (dir = configDir(), now = Date.now()) => due(readState(dir).paidAt, 3600_000, now);
// The paid tier in force: the one Samlify named, else PRICING.paidWhenUnnamed, else null (nothing held back).
export const paidIn = (dir = configDir(), p = readState(dir).paid) => (isTier(p) ? p : isTier(PRICING.paidWhenUnnamed) ? PRICING.paidWhenUnnamed : null);

// ---------- the limit ----------

// This week's saving from meter.json (`sync --all` writes it): without minus used, or null when a number does not read,
// it is a week old or more, or it is from the future.
export function weekSaving(m, now = Date.now()) {
  if (!m || ![m.used, m.without, m.at, now].every(num) || m.at > now || now - m.at >= 7 * 86_400_000) return null;
  return Math.max(0, m.without - m.used);
}

// true when no save is to be asked for:
//   - no paid tier, or a known Claude plan the paid tier matches or exceeds: never stopped;
//   - a known larger plan: stopped once the saving reaches the budget, and also when the saving or the budget does not
//     read (a check that cannot count says no; the line it shows is true without the count);
//   - an unknown plan: stopped only once a saving that reads reached a budget that reads, since only that backs its line.
export function limitOf({ claude, paid, meter, now = Date.now() }) {
  if (!isTier(paid)) return false;
  const sp = PRICING.tiers[paid].size, sc = isTier(claude) && PRICING.tiers[claude].size;
  if (sc && sc <= sp) return false; // sc is false for an unknown plan, and false <= 1 would be true
  const budget = sp * PRICING.perSize, saved = weekSaving(meter, now);
  const counts = budget > 0 && saved !== null; // NaN > 0 is false; an Infinity budget is no limit
  return isTier(claude) ? !counts || saved >= budget : counts && saved >= budget;
}

// The line: with a known Claude plan, the two plans (true without the count); with an unknown one, the budget reached
// (only stopped once it was).
export function lineOf(claude, paid) {
  const n = (t) => (isTier(t) ? PRICING.tiers[t].name : null);
  return n(paid) && `${n(claude) ? `You're on ${n(claude)}. Your Samlify plan covers ${n(paid)}.` : `This week's saving reached what your Samlify plan covers (${n(paid)}).`} Upgrade: samlify.com/connect`;
}

// The line, or null when one was shown today (this computer's day, from the same instant) or the note of it cannot be
// written (it would come back at every prompt).
export const onceToday = (text, dir = configDir(), now = Date.now(), day = num(now) && localDay(now)) => (text && day && updateState(dir, (st) => (st.day !== day ? { day } : null)) ? text : null);

// At a session start: notes the Claude plan, and gives the line when it changed since the last start to one the paid
// tier does not cover. An unknown plan is not noted, so a file that does not read for a while is not a change.
export function planChangeLine({ env = process.env, dir = configDir(env), now = Date.now(), claude = claudePlan(env) } = {}) {
  let before;
  if (!isTier(claude) || !updateState(dir, (st) => { before = st.claude; return before === claude ? null : { claude }; }) || !isTier(before)) return null;
  // Without a meter, limitOf is true for a known plan exactly when a paid tier exists and is smaller.
  const paid = paidIn(dir);
  return limitOf({ claude, paid, meter: null, now }) ? onceToday(lineOf(claude, paid), dir, now) : null;
}

// In the recall hook, before a save is asked for: { stop, line }, the line already through onceToday.
export function saveLimit({ env = process.env, dir = configDir(env), now = Date.now(), claude = claudePlan(env) } = {}) {
  let meter = null;
  try { meter = JSON.parse(fs.readFileSync(path.join(dir, 'meter.json'), 'utf8')); } catch { /* does not read */ }
  const paid = paidIn(dir), stop = limitOf({ claude, paid, meter, now });
  return { stop, line: stop ? onceToday(lineOf(claude, paid), dir, now) : null };
}
