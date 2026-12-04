'use strict';
/* Zero-dependency screenshot capture for signal-lost-station.

   Serves the repo on an ephemeral localhost port, drives headless Chrome
   over CDP with real pointer and key input, and writes:
     docs/standby-1440x900.png    first screen, standby briefing
     docs/dive-1440x900.png       mid-dive with live pings and decoy
     docs/sonar-lab-1440x900.png  the acoustic sonar and stealth lab
     docs/og-preview.png          1200x630 Open Graph card of the live UI

   Usage: node tools/capture-screenshots.js [--before <dir>]   (Node 22+) */

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs');
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (typeof WebSocket !== 'function') {
  console.error('capture-screenshots needs Node 22 or newer for the global WebSocket');
  process.exit(2);
}

function startServer() {
  const server = http.createServer((req, res) => {
    try {
      let p = decodeURIComponent((req.url || '/').split('?')[0]);
      if (p === '/') p = '/index.html';
      const file = path.normalize(path.join(ROOT, p));
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('nf'); return; }
      res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    } catch (e) { res.writeHead(500); res.end('err'); }
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
    server.on('error', reject);
  });
}

function launchChrome() {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'sls-shots-'));
  const errLog = fs.openSync(path.join(scratch, 'chrome-err.log'), 'w');
  const chrome = spawn(CHROME, [
    '--headless=new', '--user-data-dir=' + path.join(scratch, 'profile'), '--remote-debugging-port=0',
    '--no-first-run', '--no-default-browser-check', '--mute-audio', '--hide-scrollbars',
    '--force-color-profile=srgb', '--window-size=1440,900', 'about:blank'
  ], { stdio: ['ignore', errLog, errLog] });
  return { chrome, scratch };
}

async function devtoolsPort(chrome, scratch) {
  const file = path.join(scratch, 'profile', 'DevToolsActivePort');
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').split('\n')[0].trim();
  }
  throw new Error('DevToolsActivePort never appeared');
}

function connect(url) {
  const ws = new WebSocket(url);
  const pending = new Map();
  const listeners = [];
  let nextId = 0;
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const item = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message)); else item.resolve(message.result);
    } else if (message.method) {
      listeners.forEach((listener) => listener(message));
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  return new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve({ ws, send, listeners }));
    ws.addEventListener('error', () => reject(new Error('CDP socket failed')));
  });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const { server, port } = await startServer();
  const base = 'http://127.0.0.1:' + port;
  const { chrome, scratch } = launchChrome();
  const consoleErrors = [];
  const pageErrors = [];
  let cdp = null;
  try {
    const port = await devtoolsPort(chrome, scratch);
    const version = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json();
    cdp = await connect(version.webSocketDebuggerUrl);
    cdp.listeners.push((m) => {
      if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.text);
      if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) consoleErrors.push('console.' + m.params.type);
    });
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const page = (method, params = {}) => cdp.send(method, params, sessionId);
    await page('Page.enable');
    await page('Runtime.enable');
    await page('Network.enable');
    // A headless page can report itself hidden, which stops animation frames
    // and freezes the dive clock. Keep it focused and active for every load.
    await page('Emulation.setFocusEmulationEnabled', { enabled: true });

    const evaluate = async (expression) => {
      const result = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error('eval exception: ' + (result.exceptionDetails.exception && result.exceptionDetails.exception.description || result.exceptionDetails.text));
      return result.result.value;
    };
    const waitReady = async () => {
      for (let i = 0; i < 100; i++) {
        const ok = await evaluate('(function(){return !!(document.getElementById("labTableBody") && document.getElementById("labTableBody").children.length===5) && document.fonts.status==="loaded" && !!document.getElementById("sonar");})()');
        if (ok) break;
        await sleep(100);
      }
      await sleep(500);
    };
    const viewport = async (width, height, scale, mobile) => {
      await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: !!mobile });
    };
    const shot = async (name, clip) => {
      const capture = await page('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, ...(clip ? { clip } : {}) });
      fs.writeFileSync(path.join(OUT, name), Buffer.from(capture.data, 'base64'));
      console.log('captured docs/' + name);
    };
    const click = async (selector) => {
      const rect = await evaluate('(function(){const e=document.querySelector(' + JSON.stringify(selector) + ');if(!e)throw new Error("missing click target");e.scrollIntoView({block:"center"});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()');
      await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y, button: 'left' });
      await page('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
      await page('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    };
    const KEYS = {
      Space: { key: ' ', code: 'Space', vk: 32 }, KeyG: { key: 'g', code: 'KeyG', vk: 71 }, KeyF: { key: 'f', code: 'KeyF', vk: 70 },
      ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 }, ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
      ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 }, ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 }
    };
    const key = async (name, type) => {
      const k = KEYS[name];
      await page('Input.dispatchKeyEvent', { type, key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk });
    };
    const tap = async (name) => { await key(name, 'keyDown'); await key(name, 'keyUp'); };
    const load = async () => {
      const loaded = new Promise((resolve) => {
        const listener = (m) => { if (m.method === 'Page.loadEventFired') { resolve(); } };
        cdp.listeners.push(listener);
      });
      await page('Page.bringToFront');
      await page('Page.navigate', { url: base + '/index.html' });
      await Promise.race([loaded, sleep(15000)]);
      await page('Page.setWebLifecycleState', { state: 'active' });
      await waitReady();
    };
    // Lets the dive run until its clock passes a mark, so the screenshot does
    // not depend on how fast the headless browser services animation frames.
    const diveClock = async (mark) => {
      for (let i = 0; i < 80; i++) {
        const t = await evaluate('Number(document.getElementById("clockTxt").textContent.slice(3))');
        if (t >= mark) return t;
        await sleep(100);
      }
      return -1;
    };

    // 1. Standby first screen at the desktop judging size.
    await viewport(1440, 900, 1, false);
    await load();
    await evaluate('scrollTo(0,0)');
    await shot('standby-1440x900.png');

    // 2. Mid-dive: real click on Begin dive, steer, ping, decoy, ping again.
    await click('#startBtn');
    await diveClock(1);
    await key('ArrowRight', 'keyDown');
    await key('ArrowUp', 'keyDown');
    await diveClock(2);
    await key('ArrowUp', 'keyUp');
    await key('ArrowRight', 'keyUp');
    await evaluate('scrollTo(0, 0)');
    await tap('Space');
    await sleep(700);
    await tap('KeyG');
    await sleep(300);
    await tap('Space');
    await sleep(1500);
    const clock = await diveClock(3);
    console.log('dive screenshot taken at dive clock 00:0' + Math.max(3, clock));
    await shot('dive-1440x900.png');

    // 3. The acoustic lab.
    await evaluate('document.getElementById("labSection").scrollIntoView({block:"start"}); scrollBy(0,-14); true');
    await sleep(400);
    await shot('sonar-lab-1440x900.png');

    // 4. Open Graph card: the live standby console at 1200x630. The frame is
    //    the console itself, from the gap above the scope to just under the
    //    Systems heading, so no page margin is wasted. The browser rasterizes
    //    that region straight to 1200x630, which keeps the type vector sharp.
    await viewport(1440, 900, 1, false);
    await load();
    await evaluate('scrollTo(0,0)');
    const frame = await evaluate('(function(){const r=function(s){return document.querySelector(s).getBoundingClientRect();};return {rigLeft:r(".rig").left, rigWidth:r(".rig").width, scopeTop:r("#scope").top, systemsBottom:r("#hSys").bottom};})()');
    const ogWidth = frame.rigWidth + 20;
    const ogHeight = ogWidth * 630 / 1200;
    await shot('og-preview.png', {
      x: frame.rigLeft - 10,
      y: Math.max(frame.scopeTop - 12, frame.systemsBottom + 6 - ogHeight),
      width: ogWidth, height: ogHeight, scale: 1200 / ogWidth,
    });

    // 5. Mobile layout sanity: no horizontal overflow on a 390px phone.
    await viewport(390, 844, 2, true);
    await load();
    const overflow = await evaluate('Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth');
    console.log('mobile 390px horizontal overflow: ' + overflow + 'px');
    const clipped = await evaluate('(function(){const b=document.getElementById("startBtn").getBoundingClientRect(),s=document.getElementById("scope").getBoundingClientRect();return Math.round(Math.max(0,b.bottom-s.bottom));})()');
    console.log('mobile 390px Begin dive button clipped by scope: ' + clipped + 'px');

    if (consoleErrors.length || pageErrors.length) {
      console.error('page errors during capture', consoleErrors, pageErrors);
      process.exitCode = 1;
    } else {
      console.log('zero console errors and zero page exceptions during capture');
    }
  } finally {
    try { if (cdp) cdp.ws.close(); } catch (e) { /* already closed */ }
    try { chrome.kill('SIGTERM'); } catch (e) { /* already gone */ }
    await sleep(300);
    try { chrome.kill('SIGKILL'); } catch (e) { /* already gone */ }
    server.close();
    try { fs.rmSync(scratch, { recursive: true, force: true }); } catch (e) { /* best effort */ }
  }
}

main().catch((error) => {
  console.error('CAPTURE ERROR:', (error && error.stack) || error);
  process.exit(1);
});
