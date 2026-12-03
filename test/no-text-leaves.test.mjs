// Chats never leave the computer (William, 3 December 2026, after a pilot company asked whether chats can leak). A whole working
// day with the real client and a STUB claude (test/stub-claude.mjs, no model): earlier sessions on disk, setup's library
// build, the `samlify` command with its hooks, a save, the recall tool over MCP, the background ping, the library update
// at session end, status and saving. Every node process of it loads test/net-spy.mjs, which logs every fetch, every
// http(s) request with its body and every socket it opens. Then:
//   - every way out goes to this computer (127.0.0.1); nothing else is contacted
//   - no body, address or path that reaches Samlify holds any word of a prompt, an answer, a file name or a folder
//   - every body Samlify gets is named numbers, versions and a few fixed words, nothing else
//   - and it still works: recall found the earlier session, and the session saved (the saving)
// node --test --test-concurrency=1 test/no-text-leaves.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, pairedHome, writeSession, prompt, answer, runBin, mcpClient, ROOT } from './helpers.mjs';
import { addHooks } from '../src/install.mjs';
import { updateLibrary } from '../src/library.mjs';

const SAMLIFY = path.join(ROOT, 'bin', 'samlify.mjs');
const STUB = path.join(ROOT, 'test', 'stub-claude.mjs');
const SPY = path.join(ROOT, 'test', 'net-spy.mjs');
const H = 3600_000;
// Words that exist only in the person's sessions: none of them may be seen leaving.
const CANARY = ['zebrafinch', 'quokkavale', 'marmosetglade', 'wombatcrest', 'okapiridge', 'secret-plans', 'canaryfolder'];
// What a body to Samlify may hold besides numbers, true or false and null.
const KEYS = new Set(['session', 'size', 'start', 'turns', 'continued', 'event', 'client', 'os', 'sessions', 'messages', 'claude', 'used', 'without', 'times', 'measured', 'saves',
  'day_used', 'day_without', 'day_measured', 'day_saves', 'seven_day_resets_at', 'seven_day_used_pct', 'five_hour_resets_at', 'five_hour_used_pct', 'tz_offset_min']);
const WORD = /^(?:\d{1,4}\.\d{1,4}\.\d{1,6}|darwin|linux|win32|setup|active|saving|limits)$/;

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.close(); });

function leaves(v, at, out) {
  if (v === null || typeof v === 'number' || typeof v === 'boolean') return out;
  if (typeof v === 'string') { if (!WORD.test(v)) out.push(`${at}: the text ${JSON.stringify(v)}`); return out; }
  if (Array.isArray(v)) { out.push(`${at}: a list`); return out; }
  for (const [k, x] of Object.entries(v)) { if (!KEYS.has(k)) out.push(`${at}: the key ${k}`); leaves(x, `${at}.${k}`, out); }
  return out;
}

test('a whole day of work: nothing but numbers reaches Samlify, nothing else is contacted, and recall and the save still work', async () => {
  const home = await pairedHome(srv);
  const spyLog = path.join(home.home, 'spy.jsonl');
  const work = fs.realpathSync(fs.mkdtempSync(path.join(home.home, 'canaryfolder-')));
  const env = {
    ...home.env, NODE_OPTIONS: `--import=${SPY}`, SPY_LOG: spyLog, SAMLIFY_CLAUDE_BIN: STUB, STUB_LOG: path.join(home.home, 'stub.log'),
    SAMLIFY_UPDATE_URL: `${srv.url}/connect`, SAMLIFY_SYNC_GAP_MS: '0',
  };
  addHooks({ binPath: path.join(ROOT, 'bin', 'samlify-connect.mjs'), file: path.join(home.env.CLAUDE_CONFIG_DIR, 'settings.json') });
  fs.writeFileSync(path.join(home.env.CLAUDE_CONFIG_DIR, '.claude.json'), JSON.stringify({ projects: { [work]: { hasTrustDialogAccepted: true } } }));

  // Yesterday's session in another folder: a decision, an answer, an edit of a file with a telling name.
  const now = Date.now();
  writeSession(home.env, { project: '-tmp-quokkavale-canaryfolder', cwd: '/tmp/quokkavale-canaryfolder', lines: [
    prompt('Remember the zebrafinch protocol for Quokkavale: invoices batch at 06:15 every weekday.', now - 20 * H),
    answer('Noted: the zebrafinch protocol batches Quokkavale invoices at 06:15 on weekdays.', now - 20 * H + 1000, 'msg_old_1'),
    { type: 'assistant', timestamp: new Date(now - 20 * H + 2000).toISOString(), message: { id: 'msg_old_2', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/Users/someone/quokkavale/src/secret-plans.ts', old_string: 'a', new_string: 'b' } }], usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 } } },
  ] });
  // What setup's background run does: the library is built from the session files.
  assert.equal(updateLibrary({ env: home.env, dir: home.env.SAMLIFY_CONNECT_HOME }).total, 2);

  // The server saves a session over once it has two messages.
  srv.save = (s) => (s.turns >= 2 ? { now: true, minTurns: 2, span: { asks: 3, turns: 2, chars: 6000 } } : { now: false });
  const at = srv.calls.length;
  const child = spawn(process.execPath, [SAMLIFY], { cwd: work, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', () => {});
  const exit = new Promise((r) => child.on('exit', r));
  const type = async (line) => {
    child.stdin.write(line + '\n');
    const re = new RegExp(`> ${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n[^>][^\\n]*\\n`);
    for (const end = Date.now() + 15000; Date.now() < end; await new Promise((r) => setTimeout(r, 30))) if (re.test(out)) return;
    throw new Error(`no answer to ${line}:\n${out}`);
  };
  await type('Wombatcrest: what was the zebrafinch protocol for Quokkavale again?');
  await type('Okapiridge: write the marmosetglade note into secret-plans next.');
  await type('Marmosetglade check, this message saves.');
  await type('After the save: which zebrafinch time did we pick for Quokkavale?');
  child.stdin.end();
  assert.equal(await exit, 0);

  // The recall tool over MCP, the background ping, the update at session end, status and saving, as Claude Code and
  // the person run them.
  const c = mcpClient(env);
  const tool = await c.call('recall', { query: 'zebrafinch protocol Quokkavale invoices' });
  await c.close();
  assert.equal((await runBin(['ping'], env)).status, 0);
  assert.equal((await runBin(['sync', '--all'], env)).status, 0);
  assert.equal((await runBin(['status'], env)).status, 0);
  assert.equal((await runBin(['saving'], env)).status, 0);
  // Detached children (the background ping, the update check, the library update) finish on their own.
  for (let quiet = 0, size = -1; quiet < 15; await new Promise((r) => setTimeout(r, 200))) {
    const s = fs.existsSync(spyLog) ? fs.statSync(spyLog).size : 0;
    quiet = s === size ? quiet + 1 : 0;
    size = s;
  }

  // It still works: recall found yesterday's session in the live session and in the tool, and the session saved.
  const launches = fs.readFileSync(env.STUB_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(launches.length, 2, 'one save: the saving still works');
  const records = fs.readdirSync(path.join(home.env.CLAUDE_CONFIG_DIR, 'projects'), { recursive: true }).filter((f) => String(f).endsWith('.jsonl')).map((f) => fs.readFileSync(path.join(home.env.CLAUDE_CONFIG_DIR, 'projects', String(f)), 'utf8')).join('\n');
  assert.match(records, /From your Samlify history \(recall, exact passages\)[^"]*\[1\] \d{4}-\d{2}-\d{2} \| quokkavale-canaryfolder · Claude Code/, 'the hook gave the live session yesterday\'s passage');
  assert.match(tool.content[0].text, /zebrafinch protocol batches Quokkavale invoices at 06:15/);

  // The spy saw the traffic (a control: without it every check below would pass on nothing).
  const spied = fs.readFileSync(spyLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const fetches = spied.filter((s) => s.kind === 'fetch');
  assert.ok(fetches.some((s) => s.url.endsWith('/account/api/connect/save')), 'the save call was seen');
  assert.ok(fetches.some((s) => s.url.endsWith('/account/api/connect/usage')), 'a usage call was seen');

  // 1. Nothing but this computer was contacted, by any process.
  const port = new URL(srv.url).port;
  const away = spied.filter((s) => (s.kind === 'net' || s.kind === 'tls') ? !/^(127\.0\.0\.1|localhost|::1):/.test(s.to) && !s.to.startsWith('unix:') : !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(s.url ?? ''));
  assert.deepEqual(away, [], 'contacted something other than this computer');
  assert.deepEqual(spied.filter((s) => s.kind === 'tls'), [], 'no encrypted connection to anywhere');

  // 2. No word of the person's work in anything that left a process, or that Samlify's server received.
  const sent = JSON.stringify(spied) + JSON.stringify(srv.calls.slice(at));
  for (const w of CANARY) assert.ok(!sent.toLowerCase().includes(w), `"${w}" left the computer's processes`);
  assert.ok(!sent.includes(work) && !sent.includes(home.env.CLAUDE_CONFIG_DIR), 'a folder path left');

  // 3. Every body Samlify got: named numbers, versions and fixed words; and only on the routes that take them.
  const mine = srv.calls.slice(at);
  assert.ok(mine.length >= 3, `calls: ${mine.length}`);
  for (const c2 of mine) {
    const route = c2.path.split('?')[0];
    assert.ok(['/account/api/connect/save', '/account/api/connect/usage', '/account/api/connect/plan'].includes(route) || route.startsWith('/connect/'), `a call to ${route}`);
    assert.deepEqual(leaves(c2.body, route, []), [], JSON.stringify(c2.body));
  }
  for (const f of fetches.filter((s) => s.url.startsWith(srv.url) && s.body)) assert.deepEqual(leaves(JSON.parse(f.body), f.url, []), [], f.body);
  console.log(`MEASURE no-text-leaves: ${spied.length} ways out seen, ${fetches.length} fetches, ${mine.length} calls to Samlify (${[...new Set(mine.map((m) => m.path))].join(', ')})`);
});
