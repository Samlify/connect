/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The person's Claude plan limits as Claude Code itself reports them, kept on this computer as numbers only, so the
// usage report can say when the person's Claude week resets (William, 2 December 2026: the weekly email is timed to it).
// Two sources, both Claude Code's own:
//   - the status line's input (terminal): rate_limits.seven_day { used_percentage 0-100, resets_at epoch seconds }, and
//     five_hour the same (measured on Claude Code 2.1.334: {"seven_day":{"used_percentage":33,"resets_at":1796691600}});
//   - the stream the editor extension reads (stream.mjs): rate_limit_event.rate_limit_info.unifiedWindows.seven_day
//     { utilization 0-1, resetsAt epoch seconds } (measured the same day: utilization 0.33, the same resetsAt).
// Anything that does not read as such a number is left out; nothing else is ever kept.

import fs from 'node:fs';
import path from 'node:path';
import { configDir } from './device.mjs';

export const LIMITS_FILE = 'limits.json';
const WINDOWS = ['five_hour', 'seven_day'];
// Epoch seconds from 2020 to 2100: a reset outside that is not a time Claude Code would send.
const resetOk = (v) => Number.isSafeInteger(v) && v >= 1_577_836_800 && v <= 4_102_444_800;
const usedOk = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000;
const windowOf = (used, resets) => (usedOk(used) && resetOk(resets) ? { used: Math.round(used * 10) / 10, resets } : null);

// From the status line's input (already parsed). { five_hour?, seven_day? } or null.
export function limitsFromStatus(input) {
  const r = input?.rate_limits;
  if (!r || typeof r !== 'object') return null;
  const out = {};
  for (const w of WINDOWS) { const v = windowOf(r[w]?.used_percentage, r[w]?.resets_at); if (v) out[w] = v; }
  return Object.keys(out).length ? out : null;
}

// From a rate_limit_event's rate_limit_info. Utilization is a share (0.33 is 33 %).
export function limitsFromEvent(info) {
  if (!info || typeof info !== 'object') return null;
  const out = {};
  const u = info.unifiedWindows;
  for (const w of WINDOWS) {
    const x = u && typeof u === 'object' ? u[w] : null;
    const used = typeof x?.utilization === 'number' ? x.utilization * 100 : NaN;
    const v = windowOf(used, x?.resetsAt);
    if (v) out[w] = v;
  }
  return Object.keys(out).length ? out : null;
}

const fileOf = (dir) => path.join(dir, LIMITS_FILE);
export function readLimits(dir = configDir()) {
  try {
    const s = JSON.parse(fs.readFileSync(fileOf(dir), 'utf8'));
    if (!s || typeof s !== 'object') return {};
    const out = {};
    for (const w of WINDOWS) { const v = windowOf(s[w]?.used, s[w]?.resets); if (v) out[w] = { ...v, at: Number.isSafeInteger(s[w]?.at) ? s[w].at : 0 }; }
    return out;
  } catch { return {}; }
}

// Keeps what was found, window by window; writes only when a number changed (the status line runs often). Never throws.
export function noteLimits(found, { dir = configDir(), now = Date.now() } = {}) {
  try {
    if (!found) return false;
    const old = readLimits(dir);
    const next = { ...old };
    let changed = false;
    for (const w of WINDOWS) {
      const v = found[w] ? windowOf(found[w].used, found[w].resets) : null;
      if (!v) continue;
      const o = old[w];
      // The same numbers again: only refreshed once an hour, so a stale file still says when it was last seen.
      if (o && o.used === v.used && o.resets === v.resets && now - o.at < 3600_000 && o.at <= now) continue;
      next[w] = { ...v, at: now };
      changed = true;
    }
    if (!changed) return false;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${fileOf(dir)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(tmp, fileOf(dir));
    return true;
  } catch { return false; }
}

// The windows as the usage report sends them: { seven_day, five_hour }, each { resets_at, used } in whole numbers or
// null when none is known, when it was last seen more than 8 days ago, or when its reset has passed.
export function windowsOf(dir = configDir(), now = Date.now()) {
  const all = readLimits(dir);
  const one = (w) => (!w || !(w.at > 0) || now - w.at > 8 * 86_400_000 || w.resets * 1000 <= now ? null : { resets_at: w.resets, used: Math.min(100, Math.round(w.used)) });
  return { seven_day: one(all.seven_day), five_hour: one(all.five_hour) };
}
