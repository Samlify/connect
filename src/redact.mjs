/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// What looks like a secret is removed from a text before it leaves the computer: API keys of the common services,
// private key blocks, tokens in an Authorization header, JSON web tokens, and the value after password=, secret: and
// the like. Words and counts only; a pattern that is not certain stays out rather than eating ordinary words.

export const MARK = '[removed]';
const PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g,
  /\bwhsec_[A-Za-z0-9+/=_-]{8,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{8,}/g,
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  // A setting's name may have a prefix, as in .env and the shell: SESSION_SECRET=, GITHUB_TOKEN=, MAPS_KEY:.
  // After token or a *_key name the value must not read as a word (WORD_VALUE): primary_key: user_id stays.
  /\b((?:[A-Za-z0-9]+_)*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["']?|(?:[A-Za-z0-9]+_)+key["']?\s*[:=]\s*["']?)[^\s"',;]{4,}/gi,
  /\b[A-Za-z0-9+/_-]{40,}={0,2}(?![A-Za-z0-9+/_-])/g,
];
const LONG = PATTERNS[PATTERNS.length - 1];
const SETTING = PATTERNS[PATTERNS.length - 2];
// A name that is also schema and type text (`token: string`, `sort_key=created_at`, `max_token=4096`): its value is
// kept when it is lowercase words joined by _ (a type word is one), or a short number after a count's name (max_,
// min_ or num_token). A capital, a digit or a symbol in the words, and a number after any other name (`OTP_TOKEN=`), go.
const WORD_NAME = (keep) => !/(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)["']?\s*[:=]\s*["']?$/i.test(keep);
const WORD_VALUE = /^[a-z]+(?:_[a-z]+)*$/;
const COUNT_NAME = /(?:^|_)(?:max|min|num)_token["']?\s*[:=]\s*["']?$/i;
const WORD_KEPT = (keep, v) => WORD_NAME(keep) && v.length <= 20 && (WORD_VALUE.test(v) || (/^[0-9]{1,8}$/.test(v) && COUNT_NAME.test(keep)));
// Ordinary long runs a developer recalls, which the last pattern would eat: a commit or a SHA-256 (exactly 40 or 64
// lowercase hex characters) and a folder path whose every part is a word (`src/components/settings/billing-page`).
// A base64 secret has a + or a part that is not a word, so it still goes. A hex run is a commit only in prose: after
// = or : (a setting's value, so `commit: <hex>` goes too), after a name ending in token, key, secret, password or
// Bearer with a space (`SESSION_SECRET <hex>`, `API_KEY "<hex>"`) or after a long option (`--body <hex>`) it is a
// secret (`openssl rand -hex 32`). Still kept: a bare hex run in prose with no such name before it.
const HEX_SETTING = /(?:[:=]\s*["']?|(?:^|[^A-Za-z0-9])(?:[A-Za-z0-9]+_)*(?:token|key|secret|password|passwd|pwd|bearer)\s+["']?|--[A-Za-z][A-Za-z0-9-]*\s+["']?)$/i;
const ORDINARY = (m, before) => (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(m) && !HEX_SETTING.test(before))
  || (m.includes('/') && m.split('/').every((s) => /^[A-Za-z][a-z0-9_-]*$/.test(s)));

export function redact(text) {
  if (typeof text !== 'string') return '';
  let out = text;
  for (const p of PATTERNS) {
    out = out.replace(p, (m, ...rest) => {
      const keep = rest[0];
      if (p === SETTING && WORD_KEPT(keep, m.slice(keep.length))) return m;
      if (p === LONG && ORDINARY(m, rest.at(-1).slice(Math.max(0, rest.at(-2) - 40), rest.at(-2)))) return m;
      return typeof keep === 'string' && /[:=]/.test(keep) ? keep + MARK : MARK;
    });
  }
  return out;
}
