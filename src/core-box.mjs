/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The locked box the closed core runs in (3 December 2026). The core (core.min.js next to this file: src/ in the
// repository, bin/ in the package) is the one part of Samlify Connect that is not open: it decides how Samlify saves.
// Here is why it cannot touch anything:
//   - It runs in a new node:vm context whose global object has no prototype and nothing on it: no require, no
//     process, no fetch, no timers, no Buffer, no console. Only the language's own built-ins (JSON, Math, Date, ...).
//   - Code from strings is off in that context (eval and new Function throw), so it cannot reach a constructor of this
//     process to get out, and import() has no loader, so it cannot load a module.
//   - Nothing of this process goes in: every call passes only strings, numbers and true or false, and only a string (or
//     null) comes back, which this side parses itself.
//   - Every call has a time limit.
// So it gets text in and gives text back; reading the session record, writing files, starting claude and every request
// to Samlify are done by the open code around it, where anyone can read them.

import fs from 'node:fs';
import vm from 'node:vm';

export const CORE_FILE = 'core.min.js';
const NAMES = new Set(['note', 'continued', 'order', 'sample']);
const PRIMITIVE = new Set(['string', 'number', 'boolean']);

// Loads `source` into a new locked context; returns call(name, ...args). Throws when the source does not give the API.
// 20 seconds: the longest record the open side passes (50 MB) takes a few; past it the call fails and the session goes
// on as it is.
export function boxOf(source, { timeoutMs = 20_000 } = {}) {
  const sandbox = Object.create(null);
  const context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
  // V8 puts a console into every new context; it goes too, so nothing at all leaves the box.
  vm.runInContext('delete globalThis.console;', context);
  vm.runInContext(String(source), context, { timeout: timeoutMs, filename: CORE_FILE });
  const api = sandbox.core;
  if (!api || typeof api !== 'object') throw new Error('core: no API');
  sandbox.__core = api;
  return function call(name, ...args) {
    if (!NAMES.has(name) || typeof api[name] !== 'function') throw new Error(`core: no ${name}`);
    if (!args.every((a) => PRIMITIVE.has(typeof a))) throw new Error('core: strings, numbers and true or false only');
    args.forEach((a, i) => { sandbox[`__a${i}`] = a; });
    try {
      const out = vm.runInContext(`__core.${name}(${args.map((_, i) => `__a${i}`).join(', ')})`, context, { timeout: timeoutMs });
      if (out !== null && typeof out !== 'string') throw new Error('core: not a string');
      return out === null ? null : JSON.parse(out);
    } finally { args.forEach((_, i) => { delete sandbox[`__a${i}`]; }); }
  };
}

let shared = null;
// The core of this copy, loaded once per process from the file next to this one.
export function core() {
  if (!shared) shared = boxOf(fs.readFileSync(new URL(`./${CORE_FILE}`, import.meta.url), 'utf8'));
  return shared;
}
