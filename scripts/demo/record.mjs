#!/usr/bin/env node
/*
 * Records the README demo from the REAL OpenCode web UI with the REAL
 * userscript injected at document-start (the script declares
 * @grant none / @run-at document-start, so page-context injection is
 * equivalent to a userscript manager).
 *
 * Prerequisites:
 *   - scratch server:  sh scripts/demo/serve.sh            (port 4097, isolated XDG dirs)
 *   - seeded session:  node scripts/demo/seed.mjs <sessionId>
 *
 *   node scripts/demo/record.mjs <sessionId>               # screencast → 20 fps frames
 *   node scripts/demo/record.mjs <sessionId> --keys        # milestone stills for review
 *
 * Everything shown is the script's own behavior: the cursor walks the
 * rail ticks, the popover previews each turn, a click jumps to the
 * message and highlights it. The drawn cursor (headless pointers are
 * not captured) is the only overlay — the page itself is never modified.
 */
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const scriptSrc = readFileSync(path.join(repo, 'opencode-web-minimap.user.js'), 'utf8');

const sessionId = process.argv[2];
const keysOnly = process.argv.includes('--keys');
if (!sessionId) { console.error('usage: record.mjs <sessionId> [--keys]'); process.exit(1); }

const W = 1200, H = 750, SCALE = 2, FPS = 20;
const PORT = 4097;
const BASE = `http://127.0.0.1:${PORT}`;
/* the web app's session route is /server/<base64url(serverKey)>/session/<id>,
   the server key being the server's own URL (health chunk: Key.make(url)) */
const serverKeyB64 = Buffer.from(BASE, 'utf8').toString('base64')
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const URL_ = `${BASE}/server/${serverKeyB64}/session/${sessionId}`;
const password = readFileSync('/tmp/opencode/ocpw', 'utf8').trim();

/* the session cookie the web app itself uses after the first Basic login
   (mirrors the server's opencode_session_<port> token scheme) */
const exp = String(Math.floor(Date.now() / 1000) + 2592000);
const k1 = crypto.createHmac('sha256', password).update('opencode-session-v1').digest();
const cookie = `${exp}.${crypto.createHmac('sha256', k1).update(exp).digest('base64url')}`;

const frameDir = '/tmp/opencode/demo-live-frames';
const keyDir = '/tmp/opencode/demo-live-keys';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const easeInOut = (t) => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    '--force-color-profile=srgb', '--disable-lcd-text', '--font-render-hinting=none'],
});
const page = await browser.newPage();
await page.setViewport({ width: W, height: H, deviceScaleFactor: SCALE });
await page.setCookie({ name: `opencode_session_${PORT}`, value: cookie, domain: '127.0.0.1', path: '/' });
/* match the product's dark look before any page script runs */
await page.evaluateOnNewDocument(`localStorage.setItem('opencode-theme-id','oc-2');
  localStorage.setItem('opencode-color-scheme','dark');`);
await page.evaluateOnNewDocument(scriptSrc);

await page.goto(URL_, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(
  `document.querySelectorAll('.oc-qnav-item').length >= 8`, { timeout: 30000 });
await sleep(600);   // fonts/theme settle

/* ---------- the only overlay: a drawn cursor ---------- */

const CURSOR_SVG = `<svg width="22" height="24" viewBox="0 0 22 24" fill="none">
  <path d="M4 1.6 4 19.2 8.6 14.9 11.6 21.6 14.9 20.1 11.9 13.6 18 13.2 4 1.6Z"
        fill="#f2f5f9" stroke="#11151b" stroke-width="1.4" stroke-linejoin="round"/></svg>`;

const PARK = { x: 600, y: H + 60 };   // fully off-screen
const TARGET = 3;                     // «Write a debounce hook…»

await page.evaluate((svg, park) => {
  const c = document.createElement('div');
  c.id = 'demo-cursor';
  c.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;' +
    'filter:drop-shadow(0 2px 5px rgba(0,0,0,.55));will-change:transform;';
  c.innerHTML = svg;
  c.style.transform = `translate(${park.x - 4}px, ${park.y - 2}px)`;
  document.body.appendChild(c);
}, CURSOR_SVG, PARK);

/* move the real pointer and the drawn cursor together */
const mv = (x, y) => Promise.all([
  page.mouse.move(x, y),
  page.evaluate((x, y) => {
    const el = document.getElementById('demo-cursor');
    if (el) el.style.transform = `translate(${x - 4}px, ${y - 2}px)`;
  }, x, y),
]);const press = (down) => page.evaluate((down) => {
  const el = document.getElementById('demo-cursor');
  if (el) el.style.scale = down ? '.88' : '1';
}, down);

const rect = (sel, idx = 0) => page.evaluate((sel, idx) => {
  const el = document.querySelectorAll(sel)[idx];
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
}, sel, idx);

/* ---------- storyboard ---------- */

const glide = async (from, to, K) => {
  for (let k = 1; k <= K; k++) {
    const e = easeInOut(k / K);
    await mv(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e);
    await sleep(15);
  }
};

/* ---------- prep: open the session settled at the top of the chat
   (the app opens at the bottom; this runs before the screencast) ---------- */
const prep = async () => {
  await mv(PARK.x, PARK.y);                 // cursor parked off-screen
  await page.mouse.move(620, 400);          // real pointer over the chat for the wheel
  for (let k = 0; k < 12; k++) { await page.mouse.wheel({ deltaY: -700 }); await sleep(45); }
  await sleep(800);
};

async function storyboard(milestone) {
  await sleep(800);                         // settle on the full chat

  /* walk the rail: each tick opens its preview as the cursor passes */
  const ticks = [];
  for (let i = 0; i < 8; i++) {
    const r = await rect('.oc-qnav-item', i);
    ticks.push({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
  }
  await glide(PARK, ticks[0], 14);
  await sleep(350);                         // first preview settles
  if (milestone) await milestone('hover');

  for (let i = 1; i <= TARGET; i++) {
    await glide(ticks[i - 1], ticks[i], 5);
    await sleep(i === TARGET ? 550 : 180);
  }
  if (milestone) await milestone('popover');

  {   // click the target tick
    const t = ticks[TARGET];
    await mv(t.x, t.y);
    await sleep(80);
    await press(true);
    await page.mouse.down();
    await sleep(60);
    await page.mouse.up();
    await press(false);
  }

  await mv(640, 500);                       // leave the rail → popover closes
  await sleep(250);
  await page.waitForFunction(
    `document.querySelectorAll('.oc-qnav-item')[${TARGET}]?.classList.contains('is-active')`,
    { timeout: 5000 }).catch(() => {});
  await sleep(1100);                        // scroll + the script's own highlight
  if (milestone) await milestone('arrived');
  await sleep(450);

  await page.evaluate(() => {               // fade the pointer before the loop cut
    const c = document.getElementById('demo-cursor');
    if (c) c.style.opacity = '0';
  });
  await sleep(350);
  if (milestone) await milestone('end');
}

if (keysOnly) {
  rmSync(keyDir, { recursive: true, force: true });
  mkdirSync(keyDir, { recursive: true });
  const names = { hover: 'k1-hover', popover: 'k2-popover', arrived: 'k3-arrived', end: 'k4-end' };
  await prep();
  await storyboard((key) => page.screenshot({ path: `${keyDir}/${names[key]}.png` }));
  await browser.close();
  console.log('keys done →', keyDir);
  process.exit(0);
}

/* ---------- screencast (frames are captured at 1200×750 CSS size) ---------- */
rmSync(frameDir, { recursive: true, force: true });
mkdirSync(frameDir, { recursive: true });

await prep();

const cdp = await page.createCDPSession();
const frames = [];
let ackQueue = Promise.resolve();
cdp.on('Page.screencastFrame', (p) => {
  ackQueue = ackQueue.then(() => cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }));
  frames.push({
    ts: p.metadata?.timestamp ?? frames.length / 60,
    buf: Buffer.from(p.data, 'base64'),
  });
});
await cdp.send('Page.startScreencast', {
  format: 'png', everyNthFrame: 1, maxWidth: W * SCALE, maxHeight: H * SCALE,
});

await storyboard(null);

await cdp.send('Page.stopScreencast');
await sleep(300);
await browser.close();

/* resample to fixed fps; capture gaps are collapsed — static periods
   produce no screencast frames and would otherwise stretch the timeline */
const MAX_GAP = 0.55;   // seconds a captured frame may be held
let slot = 0;
const write = (buf) =>
  writeFileSync(`${frameDir}/f${String(slot++).padStart(4, '0')}.png`, buf);
for (let i = 0; i < frames.length; i++) {
  const gap = i + 1 < frames.length ? frames[i + 1].ts - frames[i].ts : MAX_GAP;
  const n = Math.max(1, Math.round(Math.min(gap, MAX_GAP) * FPS));
  for (let k = 0; k < n; k++) write(frames[i].buf);
}
console.log('screencast frames:', frames.length, '→', slot, 'slots @' + FPS + 'fps');
console.log('frames written →', frameDir);
