/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// The Claude Code update guard (William, 2 December 2026). A save writes Claude Code's own record format
// (continued.mjs), measured on 2.1.334 only. When `samlify` starts and the installed Claude Code is a version that has
// not passed, a check runs in the background, never before claude: in a temp folder with its own Claude Code config,
// against a stand-in Messages API on this computer (no model, no cost, nothing leaves the computer), that Claude Code
// writes a one-turn record, a continued record is written from it the way a save writes one, and `claude -p --resume`
// of it must succeed and send the model the note, the new message, and the earlier message once (twice means the
// earlier part was not left out). Pass: the version is remembered. Fail or unsure: a save on that version goes on in
// a new session with the note instead (wrap.mjs), and `samlify-connect status` and `saving` say so in one sentence.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { configDir } from './device.mjs';
import { continueSession } from './continued.mjs';

// Measured by hand with the continued record, shipped with the package.
export const KNOWN_GOOD = Object.freeze(['2.1.334']);
const RETRY_MS = 86_400_000; // a version that failed or was unsure is checked again after a day
const LIMIT_MS = 20_000; // the whole check at most; it took about 0.5 s on 2.1.334
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fileOf = (dir) => path.join(dir, 'claude-check.json');

export function claudeVersion(bin = 'claude', env = process.env, timeout = 5000) {
  try {
    const r = spawnSync(bin, ['--version'], { env, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'] });
    return (r.status === 0 && /^(\d+\.\d+\.\d+)\b/.exec(String(r.stdout).trim())?.[1]) || null;
  } catch { return null; }
}

export function readCheck(dir = configDir()) {
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(dir), 'utf8'));
    const failed = j.failed && typeof j.failed === 'object' && !Array.isArray(j.failed) ? j.failed : {};
    const bins = j.bins && typeof j.bins === 'object' && !Array.isArray(j.bins) ? j.bins : {};
    return { passed: Array.isArray(j.passed) ? j.passed.filter((v) => typeof v === 'string') : [], failed, last: j.last ?? null, bins };
  } catch { return { passed: [], failed: {}, last: null, bins: {} }; }
}

// Where `bin` is: an absolute path as it is, a bare name looked up on PATH; null when not found.
export function binPath(bin, env = process.env) {
  if (typeof bin !== 'string' || !bin) return null;
  if (bin.includes('/')) return path.resolve(bin);
  for (const d of String(env.PATH ?? '').split(path.delimiter)) {
    try { if (d && fs.statSync(path.join(d, bin)).isFile()) return path.join(d, bin); } catch { /* not here */ }
  }
  return null;
}
const stampOf = (f) => { try { const s = fs.statSync(f); return `${s.size}:${Math.round(s.mtimeMs)}`; } catch { return null; } };

// Whether a start should run the check in the background (the terminal command and the editor both ask, 4 December
// 2026): no only when this very file was seen before, unchanged since, as a version already passed or failed less than
// a day ago. So the check runs once per Claude Code version, and an unchanged one costs a start no process at all.
export function checkDue({ bin = 'claude', env = process.env, dir = configDir(env) } = {}) {
  const f = binPath(bin, env), c = readCheck(dir), seen = f && c.bins[f];
  if (!seen || seen.stamp !== stampOf(f)) return true;
  return !(checkOf(seen.version, dir) === 'good' || Date.now() - (c.failed[seen.version]?.at ?? 0) < RETRY_MS);
}

function writeCheck(dir, c) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${fileOf(dir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(c), { mode: 0o600 });
  fs.renameSync(tmp, fileOf(dir));
}

// Remembers which version a file was, so the next start need not ask it (at most 20 files).
function noteBin(dir, bin, env, version) {
  const f = binPath(bin, env), stamp = f && stampOf(f);
  if (!stamp) return;
  const c = readCheck(dir);
  if (c.bins[f]?.stamp === stamp && c.bins[f]?.version === version) return;
  const { [f]: _old, ...rest } = c.bins;
  void _old;
  c.bins = Object.fromEntries([...Object.entries(rest), [f, { stamp, version }]].slice(-20));
  try { writeCheck(dir, c); } catch { /* asked again next start */ }
}

// 'good' | 'failed' | 'unchecked': only 'good' may continue the conversation at a save.
export function checkOf(version, dir = configDir()) {
  if (typeof version !== 'string' || !version) return 'unchecked';
  if (KNOWN_GOOD.includes(version)) return 'good';
  const c = readCheck(dir);
  if (c.passed.includes(version)) return 'good';
  return c.failed[version] ? 'failed' : 'unchecked';
}

function remember(dir, version, r) {
  const c = readCheck(dir);
  if (r.ok) { c.passed = [...new Set([...c.passed, version])].slice(-20); delete c.failed[version]; } else c.failed[version] = { at: Date.now(), why: r.why };
  c.last = { version, ok: r.ok, ms: r.ms, at: Date.now() };
  writeCheck(dir, c);
}

// The stand-in Messages API: answers every request "OK" (streamed when asked) and keeps what it was sent.
function standIn() {
  const bodies = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* not JSON */ }
      const json = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (/count_tokens/.test(req.url)) return json(200, { input_tokens: 1 });
      if (!/^\/v1\/messages(\?|$)/.test(req.url)) return json(404, { type: 'error', error: { type: 'not_found_error', message: 'none' } });
      bodies.push(body);
      const usage = { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 };
      const message = { id: `msg_check_${bodies.length}`, type: 'message', role: 'assistant', model: body.model ?? 'check', content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn', stop_sequence: null, usage };
      if (!body.stream) return json(200, message);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      ev('message_start', { message: { ...message, content: [], stop_reason: null } });
      ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'OK' } });
      ev('content_block_stop', { index: 0 });
      ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } });
      ev('message_stop', {});
      res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    bodies, url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  })));
}

// One `claude -p --output-format json` run: its parsed result, or null (ended, killed at `until`, or not JSON).
function runClaude(bin, args, { cwd, env, until }) {
  return new Promise((resolve) => {
    let out = '', child;
    try { child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return resolve(null); }
    const timer = setTimeout(() => child.kill('SIGKILL'), Math.max(0, until - Date.now()));
    child.stdout.on('data', (d) => { if (out.length < 1_000_000) out += d; });
    child.on('error', () => {});
    child.on('close', (code) => {
      clearTimeout(timer);
      try { resolve(code === 0 ? JSON.parse(out.trim().split('\n').at(-1)) : null); } catch { resolve(null); }
    });
  });
}

const EARLIER = 'samlify-check-earlier-turn', NEXT = 'samlify-check-next-turn', NOTE = 'samlify-check-note';

// { ok, why }: whether this Claude Code goes on from a continued record as a save needs it to.
export async function probe({ bin = 'claude', env = process.env, limitMs = LIMIT_MS } = {}) {
  const api = await standIn();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-check-')));
  try {
    const cfg = path.join(root, 'config'), cwd = path.join(root, 'work');
    fs.mkdirSync(cfg); fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(cfg, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, projects: {} }));
    // Nothing of the person's: no login, settings, hooks or MCP servers; only the stand-in is reached.
    const e = Object.fromEntries(Object.entries(env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|SAMLIFY|OTEL)/.test(k)));
    Object.assign(e, { HOME: root, CLAUDE_CONFIG_DIR: cfg, ANTHROPIC_API_KEY: 'samlify-check-key', ANTHROPIC_BASE_URL: api.url, DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' });
    const until = Date.now() + limitMs;
    const first = await runClaude(bin, ['-p', '--output-format', 'json', '--', EARLIER], { cwd, env: e, until });
    const from = first?.session_id;
    if (!ID.test(from ?? '')) return { ok: false, why: 'unsure: the first answer could not be read' };
    const projects = path.join(cfg, 'projects');
    const file = fs.readdirSync(projects).map((d) => path.join(projects, d, `${from}.jsonl`)).find((f) => fs.existsSync(f));
    if (!file) return { ok: false, why: 'unsure: no record where a save looks for it' };
    const to = continueSession({ file, from, size: fs.statSync(file).size, note: NOTE, keep: 1, linked: true });
    if (!to) return { ok: false, why: 'the record is not in the format a save knows' };
    const next = await runClaude(bin, ['-p', '--output-format', 'json', '--resume', to, '--', NEXT], { cwd, env: e, until });
    if (!next || next.is_error === true || next.session_id !== to) return { ok: false, why: 'the continued record did not resume' };
    const sent = api.bodies.map((b) => JSON.stringify(b.messages ?? [])).find((s) => s.includes(NEXT));
    if (!sent || !sent.includes(NOTE)) return { ok: false, why: 'the model was not sent the note and the new message' };
    if (sent.split(EARLIER).length !== 2) return { ok: false, why: 'the earlier turn was not sent exactly once' };
    return { ok: true };
  } catch { return { ok: false, why: 'unsure: the check could not run' };
  } finally {
    await api.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// What `samlify` and the editor run in the background at a start (checkDue): checks the installed version unless it is known, passed, or
// failed less than a day ago, or a check is running. Returns { version, state, ms, why }.
export async function runCheck({ bin = 'claude', env = process.env, dir = configDir(env) } = {}) {
  const version = claudeVersion(bin, env);
  if (!version) return { version: null, state: 'unchecked' };
  noteBin(dir, bin, env, version);
  const state = checkOf(version, dir);
  const failed = readCheck(dir).failed[version];
  if (state === 'good' || (failed && Date.now() - failed.at < RETRY_MS)) return { version, state };
  const lock = path.join(dir, 'claude-check.lock');
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { if (Date.now() - fs.statSync(lock).mtimeMs > 2 * LIMIT_MS) fs.rmSync(lock, { force: true }); } catch { /* none */ }
    fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
  } catch { return { version, state }; } // another check runs
  try {
    const t = Date.now();
    const r = await probe({ bin, env });
    r.ms = Date.now() - t;
    remember(dir, version, r);
    return { version, state: r.ok ? 'good' : 'failed', ms: r.ms, why: r.why };
  } finally { fs.rmSync(lock, { force: true }); }
}

// [sv, en] when the installed Claude Code may not continue the conversation at a save; [] when it may or is not found.
// Neutral on purpose (3 December 2026): what the person can expect, never how the saving works.
export function guardLines({ bin = 'claude', env = process.env, dir = configDir(env) } = {}) {
  const v = claudeVersion(bin, env);
  const s = checkOf(v, dir);
  if (!v || s === 'good') return [];
  if (s === 'failed') {
    return [`Claude Code ${v} klarade inte Samlifys kontroll, så Samlify fungerar på ett begränsat sätt med den versionen.`,
      `Claude Code ${v} did not pass Samlify's check, so Samlify works in a reduced way with this version.`];
  }
  return [`Claude Code ${v} kontrolleras nästa gång samlify startar.`,
    `Claude Code ${v} is checked the next time samlify starts.`];
}
