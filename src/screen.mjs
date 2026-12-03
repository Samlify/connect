/*! Samlify Connect. Copyright (c) 2026 Samlify. All rights reserved. Proprietary, licensed only for use with a Samlify subscription. */
// Screen layer of `samlify`: claude runs in a pseudo terminal samlify owns (pty-helper.py), so a save swaps claudes
// unseen. Bytes pass through unchanged. Without python3 or a terminal, or with SAMLIFY_PTY=0, claude runs directly.
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pty-helper.py');
// The next claude is shown when it rests after clearing the screen or after drawing, or at `latest`, or when it ends.
export const SWAP = Object.freeze({ cleared: 12, quiet: 80, latest: 4000, cut: 150, ready: 5000 });
const isExec = (f) => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } };

// macOS /usr/bin/python3 is a shim that asks to install the developer tools: used only when they are there.
export function findPython(env = process.env, platform = process.platform) {
  if (platform !== 'darwin' && platform !== 'linux') return null;
  for (const dir of String(env.PATH ?? '').split(path.delimiter)) {
    const f = dir && path.join(dir, 'python3');
    if (!f || !isExec(f)) continue;
    let real = f;
    try { real = fs.realpathSync(f); } catch { /* as it is */ }
    if (platform !== 'darwin' || real !== '/usr/bin/python3') return f;
    const r = spawnSync('/usr/bin/xcode-select', ['-p'], { encoding: 'utf8', timeout: 2000 });
    const inner = r.status === 0 && path.join(String(r.stdout).trim(), 'usr/bin/python3');
    if (inner && isExec(inner)) return inner;
  }
  return null;
}

// What the output left switched on, and whether it stops inside a sequence or a character.
const INCOMPLETE = /(?:\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*|\][^\x07\x1b]*\x1b?|P[^\x1b]*\x1b?)?|[\xc0-\xdf]|[\xe0-\xef][\x80-\xbf]?|[\xf0-\xf7][\x80-\xbf]{0,2})$/;
const RESET = ['1049', '1047', '47', '1000', '1002', '1003', '1005', '1006', '1015', '1016', '1004', '2004', '2031', '2026'];
export class Modes {
  constructor() { this.on = new Map(); this.kitty = 0; this.partial = ''; }
  feed(buf) {
    const s = this.partial + buf.toString('latin1');
    for (const m of s.matchAll(/\x1b\[\?([\d;]+)([hl])/g)) for (const n of m[1].split(';')) this.on.set(n, m[2] === 'h');
    for (const m of s.matchAll(/\x1b\[([><])(\d*)u/g)) this.kitty = m[1] === '>' ? this.kitty + 1 : Math.max(0, this.kitty - Number(m[2] || 1));
    this.partial = INCOMPLETE.exec(s.slice(-4096))?.[0] ?? '';
  }
  get clean() { return !this.partial; }
  restore() {
    let s = this.partial ? '\x18' : '';
    for (const n of RESET) if (this.on.get(n)) s += `\x1b[?${n}l`;
    if (this.on.get('25') === false) s += '\x1b[?25h';
    return s + '\x1b[<u'.repeat(this.kitty);
  }
}

// One claude in its own pseudo terminal, used like a ChildProcess.
class Session extends EventEmitter {
  constructor({ python, bin, args, env, rows, cols }) {
    super();
    this.held = [];
    const p = this.proc = spawn(python, ['-I', HELPER, String(rows || 0), String(cols || 0), bin, ...args], { env: { PATH: env.PATH ?? '' }, stdio: ['pipe', 'pipe', 'ignore', 'pipe', 'pipe'] });
    this.pid = p.pid;
    p.stdin.on('error', () => {}); p.stdio[3].on('error', () => {});
    p.stdio[3].write(JSON.stringify(env) + '\n');
    let got = '';
    this.ready = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), SWAP.ready);
      p.stdio[4].on('data', (d) => {
        got += d;
        if (/^ok \d+\n/.test(got)) { clearTimeout(timer); resolve(true); }
        for (; /^ok \d+\n[^]*T\n/.test(got); got = got.replace(/T\n/, '')) this.emit('stopped'); // Ctrl+Z
      });
      p.once('close', () => { clearTimeout(timer); resolve(/^ok \d+\n/.test(got)); });
      p.once('error', () => { clearTimeout(timer); resolve(false); });
    });
    p.stdout.on('data', (d) => { this.lastAt = Date.now(); this.emit('data', d); });
    p.once('close', (code, signal) => { this.exited = true; this.emit('exit', code, signal); });
    p.once('error', () => {});
  }
  kill(sig = 'SIGTERM') { try { return this.proc.kill(sig); } catch { return false; } }
  write(d) { if (!this.exited) this.proc.stdin.write(d); }
  tell(line) { if (!this.exited) this.proc.stdio[3].write(line + '\n'); }
  resize(rows, cols) { if (rows > 0 && cols > 0) this.tell(`W ${rows} ${cols}`); }
  detach() { this.mode = 'gone'; this.held = []; this.proc.stdin.end(); this.proc.stdio[3].end(); }
}

export class Screen {
  constructor({ python, input = process.stdin, output = process.stdout }) {
    Object.assign(this, { python, input, output, modes: new Modes(), shown: null, waiting: null, keys: [], typed: [], holding: false, pasting: false, started: false });
    this.onKey = (d) => {
      if (this.holding || !this.shown) return void this.keys.push(d);
      this.shown.write(d);
      this.track(Buffer.from(d));
    };
    this.onResize = () => { for (const s of [this.shown, this.waiting]) s?.resize(this.output.rows, this.output.columns); };
  }
  static usable({ input = process.stdin, output = process.stdout, env = process.env } = {}) {
    if (env.SAMLIFY_PTY === '0' || !input.isTTY || !output.isTTY || typeof input.setRawMode !== 'function') return null;
    return findPython(env);
  }
  begin() {
    if (this.started) return;
    this.started = true;
    this.input.setRawMode(true);
    this.input.on('data', this.onKey).resume();
    this.output.on('resize', this.onResize);
  }
  end() {
    if (!this.started) return;
    this.started = false;
    this.input.off('data', this.onKey);
    this.output.off('resize', this.onResize);
    const r = this.modes.restore();
    if (r) this.write(Buffer.from(r, 'latin1'));
    try { this.input.setRawMode(false); } catch { /* not a terminal any more */ }
    this.input.pause();
  }
  write(buf) { this.modes.feed(buf); try { this.output.write(buf); } catch { /* the terminal is gone */ } }
  // The keys of the last minute, cut at each Enter outside a paste, with the time they came: a save passes on what
  // was typed after the message it passes on to the next claude (afterSent).
  track(d) {
    const t = Date.now();
    let at = 0;
    for (const m of d.toString('latin1').matchAll(/\x1b\[20([01])~|\r/g)) {
      if (m[0] !== '\r') this.pasting = m[1] === '0';
      else if (!this.pasting) { this.typed.push({ t, d: d.subarray(at, m.index + 1), enter: true }); at = m.index + 1; }
    }
    if (at < d.length) this.typed.push({ t, d: d.subarray(at), enter: false });
    while (this.typed.length > 4096 || (this.typed.length && this.typed[0].t < t - 60_000)) this.typed.shift();
  }
  // Keys after the Enter that sent the message passed on: the last Enter that came before `sent` (when the hook began; a
  // line typed and sent while the save was decided would otherwise reach only the ending claude). Without a time, or
  // with no Enter before it, the keys after the last Enter.
  afterSent(sent) {
    const enter = (pick) => this.typed.findLastIndex((k) => k.enter && pick(k));
    let i = Number.isFinite(sent) ? enter((k) => k.t <= sent) : -1;
    if (i < 0) i = enter(() => true);
    return this.typed.slice(i + 1).map((k) => k.d);
  }
  // Ctrl+Z: claude stopped itself, so samlify stops too and the shell's fg works (no job control: claude goes on).
  suspend(s) {
    try { this.input.setRawMode(false); } catch { /* gone */ }
    let done = false;
    const resume = () => {
      if (done) return;
      done = true;
      process.off('SIGCONT', resume);
      if (this.started) try { this.input.setRawMode(true); } catch { /* gone */ }
      s.resize(this.output.rows, this.output.columns);
      s.tell('C');
    };
    process.on('SIGCONT', resume);
    try { process.kill(0, 'SIGTSTP'); } catch { /* not allowed */ }
    setTimeout(resume, 50);
  }

  // Null when the pseudo terminal cannot be made (nothing runs then). `hidden`: shown when it has drawn.
  async launch(bin, args, env, { hidden = false } = {}) {
    const s = new Session({ python: this.python, bin, args, env, rows: this.output.rows, cols: this.output.columns });
    s.mode = hidden ? 'waiting' : 'shown';
    if (hidden) { this.waiting = s; this.holding = true; } else this.shown = s;
    s.on('data', (d) => this.out(s, d));
    s.on('stopped', () => { if (this.shown === s && this.started) this.suspend(s); });
    s.once('exit', () => { if (this.waiting === s && s.ok) this.swap(s); });
    if (!(s.ok = await s.ready)) {
      s.detach();
      s.kill('SIGKILL');
      if (this.waiting === s) { this.waiting = null; this.holding = false; }
      if (this.shown === s) this.shown = null;
      return null;
    }
    if (hidden) s.timer = setTimeout(() => this.swap(s), SWAP.latest);
    if (s.exited && this.waiting === s) this.swap(s);
    return s;
  }
  out(s, d) {
    if (s.mode === 'shown' || s.mode === 'cutting') return this.write(d);
    if (s.mode !== 'waiting') return;
    s.held.push(d);
    if (/\x1b\[2J|\x1b\[\?1049h/.test(d.toString('latin1'))) s.cleared = true;
    clearTimeout(s.rest);
    s.rest = setTimeout(() => this.swap(s), s.cleared ? SWAP.cleared : SWAP.quiet);
  }
  // A hidden `s` not wanted after all (wrap.mjs, a save taken back): it ends unseen, and the keys held for it go to
  // the claude still shown, in the order typed.
  abandon(s) {
    clearTimeout(s.timer); clearTimeout(s.rest);
    if (this.waiting === s) {
      this.waiting = null;
      this.holding = false;
      const keys = Buffer.concat(this.keys.map((k) => Buffer.from(k)));
      this.keys = [];
      if (keys.length && this.shown) { this.shown.write(keys); this.track(keys); }
    }
    s.detach();
    s.kill('SIGTERM');
  }
  // Stops showing `s` once its output rests (a whole write), at the latest after SWAP.cut; keys wait from now on.
  retire(s, sent) {
    this.holding = true;
    this.keys = [...this.afterSent(sent), ...this.keys];
    this.typed = []; this.pasting = false;
    if (!s || s.mode !== 'shown') return Promise.resolve();
    s.mode = 'cutting';
    return new Promise((resolve) => {
      s.onCut = resolve;
      const check = () => { if (this.modes.clean && Date.now() - (s.lastAt ?? 0) >= 10) this.cut(s); };
      s.poll = setInterval(check, 5);
      s.force = setTimeout(() => this.cut(s), SWAP.cut);
      check();
    });
  }
  cut(s) {
    if (s.mode !== 'cutting') return;
    clearInterval(s.poll); clearTimeout(s.force);
    if (this.shown === s) this.shown = null;
    s.detach();
    s.onCut?.();
  }
  // One write: a cut sequence ended, the old keyboard protocol popped, all the next claude drew; then the keys.
  swap(s) {
    if (this.waiting !== s) return;
    clearTimeout(s.timer); clearTimeout(s.rest);
    if (this.shown && this.shown !== s) { this.shown.mode = 'cutting'; this.cut(this.shown); }
    this.waiting = null;
    const head = (this.modes.partial ? '\x18' : '') + '\x1b[?2026h' + '\x1b[<u'.repeat(this.modes.kitty);
    this.modes.partial = ''; this.modes.kitty = 0;
    const body = Buffer.concat(s.held);
    s.held = [];
    s.mode = 'shown';
    this.shown = s;
    this.write(Buffer.concat([Buffer.from(head, 'latin1'), body, Buffer.from('\x1b[?2026l', 'latin1')]));
    s.resize(this.output.rows, this.output.columns);
    this.holding = false;
    const keys = Buffer.concat(this.keys.map((k) => Buffer.from(k)));
    this.keys = [];
    if (keys.length) s.write(keys);
  }
}
