// Test helpers: a FAKE Samlify server (checks the bearer token and the device signature, keeps every call it gets, and
// answers the save with the test's own rule; the recall and history routes of older clients answer canned data), a
// connected device in a temp folder, seeded Claude Code transcripts and the library built from them on the computer, and
// an MCP client that talks to the real bin over stdio. Every name and text is SYNTHETIC.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDevice, saveDevice, signedText } from '../src/device.mjs';
import { updateLibrary } from '../src/library.mjs';
import { core } from '../src/core-box.mjs';
const wire = (order) => core()('sample', JSON.stringify(order ?? null));

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BIN = path.join(ROOT, 'bin', 'samlify-connect.mjs');
export const CODE = 'ABCD-EFGH';

export const PASSAGES = [
  { date: '2026-11-20', source: 'nordvik-api · Claude Code · you', text: 'Decision: the staging database for Nordvik Bygg moves to region eu-north-1 on Friday 4 December.' },
];

function verify(publicKey, headers, urlPath, raw) {
  const raw65 = Buffer.from(publicKey, 'base64url');
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw65.subarray(1, 33).toString('base64url'), y: raw65.subarray(33).toString('base64url') }, format: 'jwk' });
  const t = String(headers['x-samlify-device-time'] ?? '');
  try { return crypto.verify('sha256', signedText(urlPath, t, raw), { key, dsaEncoding: 'der' }, Buffer.from(String(headers['x-samlify-device-signature'] ?? ''), 'base64url')); } catch { return false; }
}

// mode: 'ok' | 'plan' (402) | 'revoked' (401) | 'error' (500 with a body that must never be shown)
export async function startServer() {
  // save: the server's save answer for the session numbers a hook sends, under the neutral names ({ now, minTurns,
  // span }); wire() puts it in the server's own format through the core (src/core.js sample). Samlify's real rule is
  // server side.
  const s = { mode: 'ok', calls: [], history: [], usage: [], devices: new Map(), answers: PASSAGES, save: () => ({ now: false }) };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const body = JSON.parse(raw.toString('utf8') || '{}');
    const send = (status, b) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
    s.calls.push({ path: req.url, body });
    // Setup without a code (FAKE): a session, then waiting until the test sets s.confirmed, then CODE once.
    if (req.url === '/account/api/connect/session') {
      if (s.sessionMode === 'rate') return send(429, { error: 'rate' });
      s.session = { pair: crypto.randomBytes(32).toString('base64url'), secret: crypto.randomBytes(32).toString('base64url'), check: 'K7QX', taken: false, until: Date.now() + (s.sessionMs ?? 15 * 60_000) };
      return send(200, { pair: s.session.pair, secret: s.session.secret, check: s.session.check, expiresAt: s.session.until + (s.clockSkewMs ?? 0), poll: 2000 });
    }
    if (req.url === '/account/api/connect/session/poll') {
      const ss = s.session;
      if (!ss || body.pair !== ss.pair || ss.taken || Date.now() > ss.until) return send(404, { error: 'expired' });
      if (body.secret !== ss.secret) return send(403, { error: 'secret' });
      if (!s.confirmed) return send(200, { state: 'waiting' });
      ss.taken = true;
      return send(200, { state: 'ready', code: CODE });
    }
    if (req.url === '/account/api/connect/pair') {
      if (body.code !== CODE || !verify(body.deviceKey, req.headers, req.url, raw)) return send(403, { error: 'code' });
      const token = crypto.randomBytes(32).toString('base64url');
      s.devices.set(token, body.deviceKey);
      s.paired = body;
      return send(200, { token });
    }
    const key = s.devices.get(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]);
    if (!key || !verify(key, req.headers, req.url, raw)) return send(401, { error: 'signature' });
    if (s.mode === 'plan') return send(402, { error: 'plan' });
    if (s.mode === 'revoked') return send(401, { error: 'revoked' });
    if (s.mode === 'hang') return; // never answers: the client's timeout must end the wait
    if (s.mode === 'error') return send(500, { error: 'Traceback: internal ranking module failed at line 12' });
    if (req.url === '/account/api/connect/usage') { s.usage.push({ body, raw: raw.toString('utf8') }); return send(200, { kept: true }); }
    if (req.url === '/account/api/connect/history') { s.history.push(...body.items); return send(200, { stored: body.items.length }); }
    // The save call takes exactly the four neutral names, as the real server's /save does (client 0.5.1 on).
    if (req.url === '/account/api/connect/save') {
      const k = Object.keys(body.session ?? {}).sort().join();
      return k === 'continued,size,start,turns' && Object.keys(body).length === 1 ? send(200, wire(s.save(body.session))) : send(400, { error: 'session' });
    }
    if (req.url === '/account/api/connect/plan') return send(200, { plan: 'ok', ...(s.tier ? { tier: s.tier } : {}) });
    if (req.url === '/account/api/connect/recall') return send(200, { passages: /staging|database|region/i.test(body.query) ? s.answers : [], ...(body.session ? wire(s.save(body.session)) : {}) });
    return send(404, { error: 'path' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  s.url = `http://127.0.0.1:${server.address().port}`;
  s.close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  return s;
}

// A temp home for one test: the device folder and Claude Code's folder, and the env that points the bin at them.
export function tempHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-connect-'));
  // SAMLIFY_KEYCHAIN 0: the tests never touch the person's keychain; the library is kept unsealed (test/library.test.mjs
  // seals one with a test item of its own).
  // No auto-update: a test must never fetch samlify.com's live release (3 December 2026: once 0.4.0 was live, the setup
  // and screen tests of an older copy updated themselves to it mid-test and went red). Update tests set their own env.
  const env = { SAMLIFY_CONNECT_HOME: path.join(home, 'connect'), CLAUDE_CONFIG_DIR: path.join(home, 'claude'), HOME: home, SAMLIFY_KEYCHAIN: '0', SAMLIFY_AUTOUPDATE: '0' };
  return { home, env };
}

export async function pairedHome(srv) {
  const t = tempHome();
  const device = createDevice();
  const token = crypto.randomBytes(32).toString('base64url');
  srv.devices.set(token, device.deviceKey);
  saveDevice({ ...device, token, engine: srv.url, pairedAt: Date.now() - 3 * 86_400_000 }, t.env.SAMLIFY_CONNECT_HOME);
  return { ...t, device: { ...device, token, engine: srv.url } };
}

// An earlier session that holds PASSAGES[0] (two days ago, as the person typed it), and the library built from it on
// this computer: what the hook and the tool find for a question about the staging database.
export function seedLibrary(env, at = Date.now() - 2 * 86_400_000) {
  const p = PASSAGES[0];
  writeSession(env, { lines: [{ type: 'user', timestamp: new Date(at).toISOString(), message: { role: 'user', content: p.text } }] });
  return updateLibrary({ env, dir: env.SAMLIFY_CONNECT_HOME, now: Date.now() });
}

// A Claude Code session file as Claude Code writes it: one JSON object per line.
export function writeSession(env, { project = '-tmp-nordvik-api', cwd = '/tmp/nordvik-api', session = crypto.randomUUID(), lines }) {
  const dir = path.join(env.CLAUDE_CONFIG_DIR, 'projects', project);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, session + '.jsonl');
  fs.appendFileSync(file, lines.map((l) => JSON.stringify({ sessionId: session, cwd, ...l }) + '\n').join(''));
  return { file, session };
}
const iso = (ms) => new Date(ms).toISOString();
export const prompt = (text, at) => ({ type: 'user', timestamp: iso(at), message: { role: 'user', content: text } });
export const answer = (text, at, id, usage = { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 50 }) =>
  ({ type: 'assistant', timestamp: iso(at), message: { id, role: 'assistant', content: [{ type: 'text', text }], usage } });

// The real bin as Claude Code starts it, without blocking this process (the fake server answers from here): { status, stdout, stderr }.
export function runBin(args, env, input = '') {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => child.kill(), 30000);
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    child.stdin.end(input);
  });
}

export function mcpClient(env, cwd = undefined) {
  const child = spawn(process.execPath, [BIN, 'mcp'], { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  let id = 0;
  const waiting = new Map();
  child.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  const request = (method, params) => new Promise((resolve) => { const n = ++id; waiting.set(n, resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  return {
    request,
    call: async (name, args) => (await request('tools/call', { name, arguments: args })).result,
    close: () => new Promise((r) => { child.on('exit', r); child.stdin.end(); }),
  };
}
