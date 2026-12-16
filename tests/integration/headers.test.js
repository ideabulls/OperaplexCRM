// Phase 1.1 B2: no other website can show the CRM in a frame.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { setup } = require('../helpers/context');
const o = require('../helpers/oauth');

let app;
before(async () => { app = await setup(); });
after(async () => { await app.stop(); });

test('every page and API response carries both framing headers', async () => {
  const reg = (await o.register(app.base)).body;
  const qs = o.authorizeQuery(reg.client_id, o.pkce().challenge);
  for (const [method, p] of [['GET', '/'], ['GET', '/index.html'], ['GET', '/api/health'], ['GET', '/api/leads'],
    ['GET', '/oauth/authorize?' + qs], ['POST', '/mcp'], ['GET', '/.well-known/oauth-authorization-server'], ['GET', '/no-such-page']]) {
    const r = await fetch(app.base + p, { method, redirect: 'manual' });
    await r.text();
    assert.equal(r.headers.get('x-frame-options'), 'DENY', p);
    assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'none'", p);
  }
});

test('OAuth pages also send no referrer, no sniffing and no caching', async () => {
  const reg = (await o.register(app.base)).body;
  const r = await fetch(app.base + '/oauth/authorize?' + o.authorizeQuery(reg.client_id, o.pkce().challenge));
  await r.text();
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('vercel.json gives static files the same two headers', () => {
  const v = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'vercel.json'), 'utf8'));
  const all = v.headers.find((x) => x.source === '/(.*)');
  const hv = Object.fromEntries(all.headers.map((x) => [x.key, x.value]));
  assert.equal(hv['X-Frame-Options'], 'DENY');
  assert.equal(hv['Content-Security-Policy'], "frame-ancestors 'none'");
});

test('Chromium refuses to show the Allow page inside another site\'s frame', async () => {
  const { chromium } = require('playwright');
  const reg = (await o.register(app.base)).body;
  const target = app.base + '/oauth/authorize?' + o.authorizeQuery(reg.client_id, o.pkce().challenge);
  // a different origin (other port) playing the attacker's page
  const evil = http.createServer((req, res) => res.end(`<iframe id="f" src="${target}"></iframe>`));
  await new Promise((r) => evil.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://localhost:${evil.address().port}/`);
    await page.waitForTimeout(1500);
    const frame = page.frames().find((f) => f !== page.mainFrame());
    const text = frame ? await frame.evaluate(() => document.body ? document.body.innerText : '').catch(() => '') : '';
    assert.ok(!/Sign in to OperaplexCRM/.test(text), 'the sign-in page must not render inside the frame');
  } finally {
    await browser.close();
    evil.close();
  }
});
