// The Worker of samlify.com/connect (scripts/page-worker.mjs) and its headline test (William, 8 December 2026): one of
// three headlines per visitor, an even split, the same one for the same visitor, nothing stored, ?headline= for a check
// by eye, the hidden count marker naming the headline shown, and the page sent private. The page here is SYNTHETIC.
//   node --test test/page-worker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { headlineOf, pageWith, workerOf, HEADLINES } from '../scripts/page-worker.mjs';

const PAGE = `<!doctype html><html><body>
    <h1 data-headline="a">Build <span class="g">2x longer</span> on your Claude plan</h1>
    <h1 data-headline="b" hidden>Ship web apps with Claude Code for <span class="g">half the usage</span></h1>
    <h1 data-headline="c" hidden>Stop waiting for your <span class="g">Claude limit</span> to reset</h1>
<p>rest</p>
<span data-count="headline_view" data-button="a" hidden></span>
</body></html>`;
const req = (ip, ua = 'Mozilla/5.0 SYNTHETIC', q = '') => new Request('https://samlify.com/connect' + q, { headers: { ...(ip ? { 'cf-connecting-ip': ip } : {}), ...(ua ? { 'user-agent': ua } : {}) } });

test('one headline is left, shown, and the marker names it; a page without the three is served as it is', () => {
  for (const v of HEADLINES) {
    const html = pageWith(PAGE, v);
    const h1 = [...html.matchAll(/<h1\b[^>]*>/g)].map((m) => m[0]);
    assert.deepEqual(h1, [`<h1 data-headline="${v}">`], v);
    assert.match(html, new RegExp(`<span data-count="headline_view" data-button="${v}" hidden></span>`));
    assert.match(html, /<p>rest<\/p>/);
  }
  assert.match(pageWith(PAGE, 'b'), /Ship web apps with Claude Code for <span class="g">half the usage<\/span><\/h1>/);
  const plain = '<html><h1>Only one</h1></html>';
  assert.equal(pageWith(plain, 'b'), plain);
});

test('the split: even over many visitors, the same headline for the same visitor, ?headline= wins, no input is a fair draw', async () => {
  const n = { a: 0, b: 0, c: 0 };
  for (let i = 0; i < 3000; i++) n[await headlineOf(req(`198.51.${i >> 8}.${i & 255}`))]++;
  for (const v of HEADLINES) assert.ok(n[v] > 850 && n[v] < 1150, JSON.stringify(n));
  for (let i = 0; i < 20; i++) {
    const ip = `2001:db8::${i.toString(16)}`;
    const first = await headlineOf(req(ip));
    for (let k = 0; k < 5; k++) assert.equal(await headlineOf(req(ip)), first, 'sticky');
  }
  for (const v of HEADLINES) assert.equal(await headlineOf(req('203.0.113.9', undefined, `?headline=${v}`)), v);
  for (const q of ['?headline=d', '?headline=', '?headline=A', '?headline=a&x=1']) assert.ok(HEADLINES.includes(await headlineOf(req('203.0.113.9', undefined, q))), q);
  assert.ok(HEADLINES.includes(await headlineOf(req(null, null))));
});

test('the written Worker serves the page with one headline, private, and the package and release note as before', async () => {
  const src = workerOf({ html: PAGE, tgz: Buffer.from('SYNTHETIC-tgz'), latest: '{"version":"9.9.9"}\n', version: '9.9.9', zips: new Map() });
  assert.ok(!src.includes(String.fromCharCode(0x2014)), 'no long dash');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'samlify-page-worker-'));
  fs.writeFileSync(path.join(dir, 'worker.mjs'), src);
  const worker = (await import(pathToFileURL(path.join(dir, 'worker.mjs')).href)).default;
  const res = await worker.fetch(req('203.0.113.9', 'ua', '?headline=c'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, max-age=300', 'no shared cache hands on one headline');
  assert.equal(res.headers.get('set-cookie'), null, 'nothing is stored');
  const html = await res.text();
  assert.deepEqual([...html.matchAll(/<h1\b[^>]*>/g)].map((m) => m[0]), ['<h1 data-headline="c">']);
  const sticky = await (await worker.fetch(req('203.0.113.9', 'ua'))).text();
  assert.equal(sticky, await (await worker.fetch(req('203.0.113.9', 'ua'))).text());
  assert.equal(await (await worker.fetch(new Request('https://samlify.com/connect/latest.json'))).text(), '{"version":"9.9.9"}\n');
  assert.equal(Buffer.from(await (await worker.fetch(new Request('https://samlify.com/connect/samlify-connect.tgz'))).arrayBuffer()).toString(), 'SYNTHETIC-tgz');
  const moved = await worker.fetch(new Request('https://samlify.com/connect/?ref=producthunt'));
  assert.deepEqual([moved.status, moved.headers.get('location')], [301, 'https://samlify.com/connect?ref=producthunt']);
  fs.rmSync(dir, { recursive: true, force: true });
});
