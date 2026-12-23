// Uses the web app like a phone: sign in, open a page, tap, type, scroll, tabs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import WebSocket from 'ws';

const site = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(`<title>Shop</title><meta name=viewport content="width=device-width"><body style="font:18px system-ui;margin:20px"><h1>Little shop</h1><p>A page on the server's browser.</p><input id=i placeholder="Your name" style="font:inherit;padding:10px;width:90%"><p><button style="font:inherit;padding:12px 20px" onclick="document.title='tapped'">Order</button><div style="height:3000px;background:linear-gradient(#cde,#edc)"></div><script>onscroll=()=>{document.title='y'+Math.round(scrollY)};i.oninput=()=>document.title=i.value;i.onkeydown=e=>{if(e.key=='Enter')document.title='enter:'+i.value}</script>`); }).listen(0);
await new Promise((r) => site.once('listening', r));
const url = `http://127.0.0.1:${site.address().port}/`, port = 18081, token = 'w'.repeat(32), shots = process.env.SHOTS;
const srv = spawn(process.execPath, ['index.js'], { env: { ...process.env, ACCESS_TOKEN: token, PORT: port, ALLOW_PRIVATE: '1', ANTHROPIC_API_KEY: '', PROFILE_DIR: mkdtempSync(join(tmpdir(), 'cb-')) }, stdio: ['ignore', 'pipe', 'inherit'] });
let phone;
try {
  await new Promise((r, j) => { srv.stdout.once('data', r); srv.once('exit', () => j(new Error('server exited'))); });
  const refused = (headers) => new Promise((r) => { const w = new WebSocket(`ws://localhost:${port}`, { headers }); w.on('open', () => r(false)); w.on('error', () => r(true)); });
  assert(await refused({ origin: `http://localhost:${port}` }), 'no cookie');
  phone = await chromium.launch({ chromiumSandbox: process.env.CHROMIUM_SANDBOX !== '0' });
  const ctx = await phone.newContext({ viewport: { width: 393, height: 760 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  const problems = []; p.on('pageerror', (e) => problems.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('401')) problems.push(m.text()); });
  const shot = async (name) => { if (shots) await p.screenshot({ path: `${shots}/${name}.png` }); };
  const title = (t) => p.waitForFunction((x) => document.getElementById('page').getAttribute('aria-label') === `Remote page: ${x}`, t, { timeout: 8000 });
  await p.goto(`http://localhost:${port}/`);
  await p.fill('#token', 'wrong'); await p.click('.primary'); await p.getByText('That token is not right.').waitFor(); await shot('login');
  await p.fill('#token', token); await p.click('.primary');
  await p.locator('#status:empty').waitFor({ state: 'attached' });
  const cookie = (await ctx.cookies())[0]; assert(cookie.httpOnly && cookie.secure && cookie.sameSite === 'Strict');
  assert(await refused({ origin: 'https://evil.example', cookie: `${cookie.name}=${cookie.value}` }), 'other site with cookie');
  console.log('ok  sign in, wrong token and other sites refused');
  await p.fill('#address', url); await p.press('#address', 'Enter'); await title('Shop'); await p.waitForTimeout(700); await shot('page');
  const size = await p.evaluate(() => [document.getElementById('page').width, document.getElementById('view').clientWidth]); assert.equal(size[0], size[1] * 2);
  const box = await p.locator('#view').boundingBox();
  await p.touchscreen.tap(box.x + 60, box.y + 215); await title('tapped');
  await p.touchscreen.tap(box.x + 100, box.y + 150); await p.click('#keyboard'); await p.keyboard.type('Zoé!'); await p.keyboard.press('Backspace'); await title('Zoé'); await shot('typing');
  await p.keyboard.press('Enter'); await title('enter:Zoé'); await p.click('#keyboard');
  console.log('ok  page, tap and typing');
  await p.mouse.move(200, 500); await p.mouse.down(); await p.mouse.move(200, 400, { steps: 5 }); await p.mouse.move(200, 300, { steps: 5 }); await p.waitForTimeout(150); await p.mouse.up();
  await p.waitForFunction(() => /y(1[5-9]\d|2\d\d)$/.test(document.getElementById('page').getAttribute('aria-label')), null, { timeout: 8000 });
  await p.click('#new'); await p.locator('#count', { hasText: '2' }).waitFor(); await p.click('#tabs'); await shot('tabs');
  await p.locator('#list li').nth(1).getByLabel(/Close/).click(); await p.locator('#count', { hasText: '1' }).waitFor({ state: 'attached' }); await p.click('#done');
  console.log('ok  scroll and tabs');
  await p.reload(); await p.locator('#status:empty').waitFor({ state: 'attached' });
  assert.deepEqual(problems, []);
  console.log('ok  still signed in after reopening');
} finally { await phone?.close(); srv.kill(); site.close(); }
console.log('All passed'); process.exit(0);
