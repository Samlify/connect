// Loaded into every node process of a test run (NODE_OPTIONS=--import=<this file>): writes one JSON line to SPY_LOG for
// every way out of the process it can see, before the call goes on unchanged: fetch (address, method, body), http and
// https requests (address and every byte written), and each new socket (net and tls: where to). Used by
// test/no-text-leaves.test.mjs. A test helper only, never shipped.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

const LOG = process.env.SPY_LOG;
const who = process.argv.slice(1, 3).map((a) => a.split('/').pop()).join(' ');
const note = (o) => { if (LOG) { try { fs.appendFileSync(LOG, JSON.stringify({ pid: process.pid, who, ...o }) + '\n'); } catch { /* the test sees the gap */ } } };
const text = (b) => (b === undefined || b === null ? '' : typeof b === 'string' ? b : b instanceof Uint8Array || Buffer.isBuffer(b) ? Buffer.from(b).toString('utf8') : `[${Object.prototype.toString.call(b)}]`);

const realFetch = globalThis.fetch;
globalThis.fetch = function spiedFetch(input, init = {}) {
  const url = typeof input === 'string' ? input : input?.url ?? String(input);
  note({ kind: 'fetch', url, method: init.method ?? 'GET', body: text(init.body) });
  return realFetch.call(this, input, init);
};

const where = (args) => {
  const a = args[0];
  if (typeof a === 'number') return `${args[1] ?? 'localhost'}:${a}`;
  if (typeof a === 'string') return a;
  if (a && typeof a === 'object') return a.path ? `unix:${a.path}` : `${a.host ?? a.hostname ?? 'localhost'}:${a.port}`;
  return '?';
};
for (const [name, mod] of [['net', net], ['tls', tls]]) {
  const real = mod.connect;
  const spied = function (...args) { note({ kind: name, to: where(args) }); return real.apply(this, args); };
  mod.connect = spied;
  if (name === 'net') mod.createConnection = spied;
}
for (const [name, mod] of [['http', http], ['https', https]]) {
  const real = mod.request;
  mod.request = function (...args) {
    const req = real.apply(this, args);
    const to = typeof args[0] === 'string' || args[0] instanceof URL ? String(args[0]) : `${args[0]?.hostname ?? args[0]?.host}:${args[0]?.port}${args[0]?.path ?? ''}`;
    const chunks = [];
    const write = req.write, end = req.end;
    req.write = function (c, ...r) { chunks.push(text(c)); return write.call(this, c, ...r); };
    req.end = function (c, ...r) { if (c && typeof c !== 'function') chunks.push(text(c)); note({ kind: name, url: to, body: chunks.join('') }); return end.call(this, c, ...r); };
    return req;
  };
}
