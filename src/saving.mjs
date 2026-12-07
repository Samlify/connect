/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The saving, shown to the person (William, 2 December 2026): "this week: X tokens saved, about Y percent", from real
// counts on this computer, never estimated, and never a factor measured somewhere else.
//
// What is counted: Claude Code's own token counts (input, cache writes, cache reads and output of every answer, as
// Claude Code writes them in its session files) and the typed messages, over the last 7 days. A session is "with
// recall" when the recall hook added passages to at least one of its messages (the ledger below), else "without".
// saved = (tokens per message without recall - tokens per message with recall) x messages with recall.
// That is a measured difference between this person's own sessions, not a controlled test of the same task, and it
// says so. With fewer than MIN_PROMPTS messages on either side it says nothing is measured yet; a difference that is
// not a saving is said as it is.

import fs from 'node:fs';
import path from 'node:path';
import { configDir } from './device.mjs';
import { usageOf, localDay, transcriptFiles, linesFrom } from './history.mjs';
import { readSaves, readSessions } from './pace.mjs';
import { COPY } from './continued.mjs';

export const WEEK_MS = 7 * 86_400_000;
export const MIN_PROMPTS = 20;
const ledgerOf = (dir) => path.join(dir, 'recall-ledger.jsonl');

// One line per message the hook answered: when, which session, how many passages. Never the message or a passage.
export function noteRecall({ session, passages, now = Date.now(), dir = configDir() }) {
  if (typeof session !== 'string' || !session || !Number.isSafeInteger(passages) || passages < 1) return;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(ledgerOf(dir), JSON.stringify({ at: now, session, passages }) + '\n', { mode: 0o600 });
  } catch { /* the saving line then counts one session less; recall itself is not stopped */ }
}

function recalledSessions(dir, sinceMs) {
  const out = new Set();
  let text = '';
  try { text = fs.readFileSync(ledgerOf(dir), 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    try { const r = JSON.parse(line); if (r.at >= sinceMs && typeof r.session === 'string') out.add(r.session); } catch { /* skip */ }
  }
  return out;
}

const fmt = (n, lang) => Math.round(n).toLocaleString(lang === 'sv' ? 'sv-SE' : 'en-US');

// { lines: [sv, en], measured } for this computer's last 7 days.
export function savingOf({ env = process.env, now = Date.now(), dir = configDir(env), pairedAt }) {
  const since = now - WEEK_MS;
  const sessions = usageOf({ env, sinceMs: since });
  const recalled = recalledSessions(dir, since);
  const sum = { with: { tokens: 0, prompts: 0 }, without: { tokens: 0, prompts: 0 } };
  const days = new Set();
  for (const [id, s] of sessions) {
    const g = recalled.has(id) ? sum.with : sum.without;
    g.tokens += s.tokens;
    g.prompts += s.prompts;
    for (const d of s.days) days.add(d);
  }
  const start = Number.isSafeInteger(pairedAt) && pairedAt > 0 ? pairedAt : now;
  const measuredDays = Math.max(0, Math.min(7, [...days].filter((d) => d >= localDay(start)).length));
  const daysSv = measuredDays >= 7 ? '' : ` (${measuredDays} av 7 dagar mätta)`;
  const daysEn = measuredDays >= 7 ? '' : ` (${measuredDays} of 7 days measured)`;
  if (sum.with.prompts < MIN_PROMPTS || sum.without.prompts < MIN_PROMPTS) {
    return {
      measured: false,
      lines: [
        `Den här veckan: inget sparande mätt ännu, ${sum.with.prompts} meddelanden med Samlify och ${sum.without.prompts} utan; det behövs minst ${MIN_PROMPTS} av varje${daysSv}.`,
        `This week: no saving measured yet, ${sum.with.prompts} messages with Samlify and ${sum.without.prompts} without; it takes at least ${MIN_PROMPTS} of each${daysEn}.`,
      ],
    };
  }
  const perWith = sum.with.tokens / sum.with.prompts, perWithout = sum.without.tokens / sum.without.prompts;
  const saved = (perWithout - perWith) * sum.with.prompts;
  if (!Number.isFinite(saved)) return { measured: false, lines: ['Den här veckan: sparandet gick inte att räkna.', 'This week: the saving could not be counted.'] };
  if (saved <= 0) {
    return {
      measured: true, saved: 0,
      lines: [
        `Den här veckan: inget sparande, ${fmt(perWith, 'sv')} tokens per meddelande med Samlify och ${fmt(perWithout, 'sv')} utan${daysSv}.`,
        `This week: no saving, ${fmt(perWith, 'en')} tokens a message with Samlify and ${fmt(perWithout, 'en')} without${daysEn}.`,
      ],
    };
  }
  const total = sum.with.tokens + sum.without.tokens;
  const pct = (saved / (total + saved)) * 100;
  const p = pct < 1 ? '<1' : String(Math.round(pct));
  return {
    measured: true, saved: Math.round(saved), percent: pct,
    lines: [
      `Den här veckan: ${fmt(saved, 'sv')} tokens sparade, ungefär ${p} % av din användning i Claude Code${daysSv}.`,
      `This week: ${fmt(saved, 'en')} tokens saved, about ${p} % of your Claude Code use${daysEn}.`,
    ],
  };
}

// ---------- the meter: what Samlify saved this week under the `samlify` command ----------
// From Claude Code's own counts in the session files of the sessions that ran through `samlify` (the SessionStart hook
// notes them; the two sessions of each save are known from the save ledger), over the last 7 days, sub-agents included:
//   used: every answer's tokens, weighted by price (WEIGHT).
//   would have used: the same answers as without the save. Each save left out the context the old session held at its
//   last answer that the new one did not hold at its first (never below 0; a save after a save adds to what the
//   earlier one left out). Every later answer of the new session would have read that much more from the cache (price
//   0.1). Its first answer would have read the old context from the cache and written only what is new, or written it
//   all when the old cache had expired by then (5 minutes or 1 hour, as Claude Code wrote it). So the save's own cache
//   write counts against it. A big drop inside the new session (Claude Code's own summary) ends what is left out.
//   Counted low: the new message's own cache write is not added to what the session would have used.
export const WEIGHT = Object.freeze({ input: 1, cacheWrite: 1.25, cacheRead: 0.1, output: 5 });
const weighed = (a) => a.input * WEIGHT.input + a.cacheWrite * WEIGHT.cacheWrite + a.cacheRead * WEIGHT.cacheRead + a.output * WEIGHT.output;
const sizeOf = (a) => a.input + a.cacheRead + a.cacheWrite;
// A big drop: the context fell under 70 % and by more than 20,000 tokens.
const shrank = (prev, a) => sizeOf(a) < sizeOf(prev) * 0.7 && sizeOf(prev) - sizeOf(a) > 20_000;

// The answers of one session file, in order: [{ at, input, cacheRead, cacheWrite, output, ttl }]; null when a count does not
// read. One answer is written on several lines with the same id: it counts once, with its last line's counts.
// `side`: a sub-agent's file, whose lines are all side chain.
export function answersOf(file, side = false) {
  const byId = new Map();
  for (let from = 0; ;) {
    const got = linesFrom(file, from);
    for (const line of got.lines) {
      if (!line.includes('"usage"')) continue;
      let d;
      try { d = JSON.parse(line); } catch { continue; }
      // A copied line (continued.mjs) is the old session's, and Claude Code's own stand-in answer has no real count.
      if (!d || d.type !== 'assistant' || !!d.isSidechain !== side || d[COPY] || d.message?.model === '<synthetic>' || !d.message?.usage) continue;
      const u = d.message.usage;
      const c = u.cache_creation ?? {};
      const ttl = c.ephemeral_5m_input_tokens > 0 && !(c.ephemeral_1h_input_tokens > 0) ? 300_000 : 3_600_000;
      const a = { at: Date.parse(d.timestamp), input: u.input_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0, ttl };
      if (!Object.values(a).every((n) => Number.isSafeInteger(n) && n >= 0)) return null; // a count that does not read: no measure
      byId.set(d.message.id ?? d.uuid, a);
    }
    if (!got.more || got.end === from) break;
    from = got.end;
  }
  return [...byId.values()];
}

function subAgentFiles(file) {
  const dir = path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents');
  try { return fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).map((n) => path.join(dir, n)); } catch { return []; }
}

// { saves, measured, used, would, times, lines: [sv, en] } for this computer's last 7 days, or from `since` (the usage
// numbers also count the day so far, connect/src/usage.mjs).
export function meterOf({ env = process.env, now = Date.now(), dir = configDir(env), since = now - WEEK_MS } = {}) {
  const noted = readSaves(dir, since);
  if (!noted) {
    return { saves: null, measured: 0, avoided: 0, cost: 0, lines: [
      'Sparandet kunde inte räknas: samlifys lista över nya sessioner gick inte att läsa.',
      'The saving could not be counted: samlify\'s list of saves could not be read.',
    ] };
  }
  const saves = noted.filter((r) => r.from && r.to).sort((a, b) => a.at - b.at);
  const files = new Map(transcriptFiles(env, since).map((f) => [path.basename(f, '.jsonl'), f]));
  const ids = new Set([...readSessions(dir, since), ...saves.flatMap((r) => [r.from, r.to])]);
  const answers = new Map([...ids].filter((id) => files.has(id)).map((id) => [id, answersOf(files.get(id))]));
  const held = new Map(); // session -> tokens left out by saves, still left out at its last answer
  const extra = new Map(); // session -> per answer, the tokens it would have read more without the saves
  const first = new Map(); // session -> { old, cold }: the context before its save, and whether that cache had expired
  let measured = 0;
  for (const r of saves) {
    const before = answers.get(r.from), after = answers.get(r.to);
    if (!before?.length || !after?.length) continue;
    measured += 1;
    const last = before.at(-1), old = sizeOf(last) + (held.get(r.from) ?? 0);
    first.set(r.to, { old, cold: after[0].at - last.at > last.ttl });
    let left = Math.max(0, old - sizeOf(after[0]));
    extra.set(r.to, after.map((a, k) => (left = k > 0 && shrank(after[k - 1], a) ? 0 : left)));
    held.set(r.to, left);
  }
  // The first answer after a save, had there been none: the old context read from the cache (or written, when cold).
  const firstWithout = (a, x, f) => {
    const all = sizeOf(a) + x - a.input, read = f.cold ? 0 : Math.min(f.old, all);
    return { input: a.input, cacheRead: read, cacheWrite: all - read, output: a.output };
  };
  let used = 0, would = 0;
  for (const [id, list] of answers) {
    if (!list) continue;
    list.forEach((a, k) => {
      if (!(a.at >= since)) return;
      const p = weighed(a), x = extra.get(id)?.[k] ?? 0, f = k === 0 && first.get(id);
      used += p;
      would += f ? weighed(firstWithout(a, x, f)) : weighed({ ...a, cacheRead: a.cacheRead + x });
    });
    for (const f of subAgentFiles(files.get(id))) for (const a of answersOf(f, true) ?? []) if (a.at >= since) { used += weighed(a); would += weighed(a); }
  }
  const times = used > 0 ? would / used : NaN;
  const base = { saves: saves.length, measured, used: Math.round(used), would: Math.round(would), times };
  // Fails closed: no measured save, or a sum that does not read, and nothing is claimed.
  if (measured < 1 || !Number.isFinite(times)) {
    return { ...base, lines: ['Den här veckan: inget sparat ännu. Det syns när en lång chatt har gått genom Samlify.', 'This week: nothing saved yet. It shows once a long chat has run through Samlify.'] };
  }
  const t = (lang) => times.toLocaleString(lang === 'sv' ? 'sv-SE' : 'en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const more = times >= 1;
  return {
    ...base,
    // Public wording never says how (William, 2 Dec 2026): what it used, what it would have used, how much further.
    // Never the word tokens either (7 Dec 2026): the person thinks in usage of their plan.
    lines: [
      more
        ? `Den här veckan: hade använt ${fmt(would, 'sv')}, använde ${fmt(used, 'sv')}. Din plan räckte ${t('sv')} gånger längre.`
        : `Den här veckan: hade använt ${fmt(would, 'sv')}, använde ${fmt(used, 'sv')}. Inget sparat den här veckan.`,
      more
        ? `This week: would have used ${fmt(would, 'en')}, used ${fmt(used, 'en')}. Your plan went ${t('en')} times as far.`
        : `This week: would have used ${fmt(would, 'en')}, used ${fmt(used, 'en')}. Nothing saved this week.`,
    ],
  };
}
