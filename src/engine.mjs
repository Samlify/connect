/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// Calls Samlify's engine with the device's token and a fresh signature. Sends JSON,
// reads JSON, and returns the parsed answer. A server error body is never shown to
// the person or the model: only our own short sentence is.

import { configDir, signHeaders } from './device.mjs';
import { PublicError, PLAN_LINE, REMOVED_LINE } from './tools.mjs';
import { USER_AGENT } from './notice.mjs';
import { noteSent } from './sent.mjs';

export const DEFAULT_ENGINE = 'https://samlify.com';
export const UNREACHABLE = 'Samlify could not be reached. Do the task without it.';

const MAX_ANSWER_BYTES = 256 * 1024;

// https, or http only to this computer itself.
export function assertSecureAddress(base) {
  if (base.startsWith('http://') && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) {
    throw new PublicError('The Samlify engine address must use https.');
  }
}

// onAccess(state): told after each answer what it said of the account (usage.mjs noteAccess): 'ok' (any 2xx), 'plan' (402),
// 'removed' (401 revoked). logDir: where the log of what is sent lives (sent.mjs).
export function createEngine({ device, baseUrl, timeoutMs = 8000, fetchImpl = globalThis.fetch, onAccess = () => {}, logDir = configDir() }) {
  if (!device || !device.token) throw new PublicError('Den här datorn är inte kopplad / This computer is not connected: samlify.com/account/connect');
  const base = String(baseUrl || device.engine || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw new PublicError('No Samlify engine address is set. Pair again.');
  assertSecureAddress(base);

  async function post(urlPath, payload) {
    const body = JSON.stringify(payload);
    // Logged first, exactly as sent; no log line, no request (sent.mjs).
    try { noteSent(base + urlPath, body, logDir); } catch { throw new PublicError('Samlify Connect could not write its log of what it sends, so nothing was sent.'); }
    let res;
    try {
      res = await fetchImpl(base + urlPath, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': USER_AGENT,
          authorization: `Bearer ${device.token}`,
          ...signHeaders(device, urlPath, body),
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new PublicError(UNREACHABLE);
    }
    if (res.status === 402) { onAccess('plan'); throw new PublicError(PLAN_LINE); }
    if (res.status === 401) {
      const why = await res.json().then((b) => b?.error, () => null);
      if (why === 'stale') throw new PublicError("Samlify refused this computer because its clock looks wrong. Check the date and time on this computer.");
      if (why === 'revoked') onAccess('removed');
      if (why === 'revoked') throw new PublicError(REMOVED_LINE);
    }
    if (res.status === 401 || res.status === 403) throw new PublicError('Samlify refused this computer. Connect it again: samlify.com/account/connect');
    if (res.status === 429) throw new PublicError('Samlify is busy for this account. Try again in a minute.');
    if (!res.ok) throw new PublicError('Samlify could not answer right now.');
    onAccess('ok');
    const text = await res.text();
    if (text.length > MAX_ANSWER_BYTES) throw new PublicError('Samlify sent an answer that is too large.');
    try {
      return JSON.parse(text);
    } catch {
      throw new PublicError('Samlify sent an answer it could not read.');
    }
  }

  return { post, base };
}
