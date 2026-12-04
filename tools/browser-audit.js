'use strict';
/* Zero-dependency headless Chromium audit for signal-lost-station.

   Serves the repo on an ephemeral localhost port, drives Chrome over a
   hand-rolled CDP WebSocket client, and checks: console errors, page
   exceptions, external network requests, horizontal overflow, real
   pointer clicks on the lab UI, and #sl= hash reload restoration.

   The browser runs --headless=new --mute-audio with a throwaway profile
   under /tmp/sls-audit-<pid>. Server, browser and scratch dir are all
   torn down in a finally block, and the script verifies no stray
   process or scratch dir survives. */

const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const SCRATCH = '/tmp/sls-audit-' + process.pid;
const PROFILE = path.join(SCRATCH, 'profile');
const results = [];
const failures = [];
function rec(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail || '' });
  if (!pass) failures.push(name + (detail ? ' - ' + detail : ''));
  console.log((pass ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  (' + detail + ')' : ''));
}

function findChrome() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/chromium'
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.md': 'text/markdown; charset=utf-8', '.ico': 'image/x-icon' };

function startServer() {
  const server = http.createServer((req, res) => {
    try {
      let p = decodeURIComponent((req.url || '/').split('?')[0]);
      if (p === '/') p = '/index.html';
      const file = path.normalize(path.join(ROOT, p));
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404); res.end('nf'); return;
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    } catch (e) { res.writeHead(500); res.end('err'); }
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
    server.on('error', reject);
  });
}

/* ---- minimal CDP WebSocket client ---- */
class WS {
  constructor(url) {
    const u = new URL(url);
    this.host = u.hostname; this.port = Number(u.port); this.path = u.pathname + u.search;
    this.buf = Buffer.alloc(0);
    this.handshook = false;
    this.pending = new Map();
    this.events = [];
    this.nextId = 1;
    this.frag = null;
  }
  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      this.sock = net.connect(Number(this.port), this.host, () => {
        const req = 'GET ' + this.path + ' HTTP/1.1\r\nHost: ' + this.host + ':' + this.port +
          '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ' + key +
          '\r\nSec-WebSocket-Version: 13\r\n\r\n';
        this.sock.write(req);
      });
      const to = setTimeout(() => reject(new Error('ws connect timeout')), 10000);
      this.sock.on('data', d => {
        this.buf = Buffer.concat([this.buf, d]);
        if (!this.handshook) {
          const idx = this.buf.indexOf('\r\n\r\n');
          if (idx === -1) return;
          const head = this.buf.slice(0, idx).toString();
          if (!/^HTTP\/1\.1 101/.test(head)) { clearTimeout(to); reject(new Error('ws handshake failed: ' + head.split('\r\n')[0])); return; }
          this.buf = this.buf.slice(idx + 4);
          this.handshook = true;
          clearTimeout(to); resolve();
        }
        this.drain();
      });
      this.sock.on('error', e => { clearTimeout(to); reject(e); });
    });
  }
  drain() {
    while (this.buf.length >= 2) {
      const b0 = this.buf[0], b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0, op = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (this.buf.length < 10) return; len = Number(this.buf.readBigUInt64BE(2)); off = 10; }
      const mlen = masked ? 4 : 0;
      if (this.buf.length < off + mlen + len) return;
      let payload = this.buf.slice(off + mlen, off + mlen + len);
      if (masked) { const mk = this.buf.slice(off, off + 4); payload = Buffer.from(payload.map((b, i) => b ^ mk[i % 4])); }
      this.buf = this.buf.slice(off + mlen + len);
      if (op === 9) { this.sendRaw(payload, 10); continue; }
      if (op === 8) { try { this.sock.end(); } catch (e) {} continue; }
      if (op === 1 || op === 0) {
        this.frag = this.frag ? Buffer.concat([this.frag, payload]) : Buffer.from(payload);
        if (fin) { this.onMessage(this.frag.toString()); this.frag = null; }
      }
    }
  }
  onMessage(text) {
    let m;
    try { m = JSON.parse(text); } catch (e) { return; }
    if (m.id !== undefined && this.pending.has(m.id)) {
      const p = this.pending.get(m.id); this.pending.delete(m.id);
      if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result);
    } else if (m.method) {
      this.events.push(m);
      for (const fn of this.listeners) fn(m);
    }
  }
  listeners = [];
  on(fn) { this.listeners.push(fn); }
  sendRaw(payload, op) {
    const mask = crypto.randomBytes(4);
    const len = payload.length;
    let head;
    if (len < 126) head = Buffer.from([0x80 | op, 0x80 | len]);
    else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | op; head[1] = 0x80 | 126; head.writeUInt16BE(len, 2); }
    else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(len), 2); }
    const masked = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
    this.sock.write(Buffer.concat([head, mask, masked]));
  }
  send(method, params, sessionId) {
    const id = this.nextId++;
    const msg = { id, method, params: params || {} };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.sendRaw(Buffer.from(JSON.stringify(msg)), 1);
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('cdp timeout ' + method)); } }, 15000);
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('eval exception: ' + JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    return r.result ? r.result.value : undefined;
  }
  close() { try { this.sock.destroy(); } catch (e) {} }
}

function waitEvent(ws, method, timeoutMs) {
  return new Promise((res, rej) => {
    const hit = ws.events.find(e => e.method === method);
    if (hit) { ws.events.splice(ws.events.indexOf(hit), 1); return res(hit.params); }
    const t0 = Date.now();
    const iv = setInterval(() => {
      const i = ws.events.findIndex(e => e.method === method);
      if (i !== -1) { clearInterval(iv); res(ws.events.splice(i, 1)[0].params); }
      else if (Date.now() - t0 > timeoutMs) { clearInterval(iv); rej(new Error('timeout waiting ' + method)); }
    }, 25);
  });
}

async function clickAt(ws, x, y) {
  await ws.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await ws.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await ws.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
async function clickEl(ws, selector) {
  const sel = JSON.stringify(selector);
  const rect = await ws.eval('(function(){const e=document.querySelector(' + sel + ');if(!e)return null;e.scrollIntoView({block:"center",inline:"center"});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height};})()');
  if (!rect || rect.w === 0) return null;
  const hit = await ws.eval('(function(){const e=document.querySelector(' + sel + ');if(!e)return false;const t=document.elementFromPoint(' + rect.x + ',' + rect.y + ');return !!(t&&(t===e||e.contains(t)));})()');
  if (!hit) return { blocked: true, x: rect.x, y: rect.y };
  await clickAt(ws, rect.x, rect.y);
  return rect;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function pollEval(ws, expr, timeoutMs) {
  const t0 = Date.now();
  for (;;) {
    try { const v = await ws.eval(expr); if (v) return v; } catch (e) {}
    if (Date.now() - t0 > timeoutMs) return null;
    await sleep(100);
  }
}

(async function main() {
  const chrome = findChrome();
  if (!chrome) { console.log('NO_CHROME - cannot run browser audit'); process.exit(2); }
  fs.mkdirSync(PROFILE, { recursive: true });
  const { server, port } = await startServer();
  const base = 'http://127.0.0.1:' + port;
  let ws = null, browser = null;
  const consoleErrors = [], pageExceptions = [], logErrors = [], externalReqs = [];

  try {
    const errLog = fs.openSync(path.join(SCRATCH, 'chrome-err.log'), 'w');
    browser = spawn(chrome, [
      '--headless=new', '--mute-audio', '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--disable-component-update', '--disable-background-networking',
      '--user-data-dir=' + PROFILE, '--remote-debugging-port=0', 'about:blank'
    ], { stdio: ['ignore', errLog, errLog] });
    browser.unref();

    // wait for DevToolsActivePort
    const portFile = path.join(PROFILE, 'DevToolsActivePort');
    let devPort = 0;
    for (let i = 0; i < 100 && !devPort; i++) {
      await sleep(100);
      if (fs.existsSync(portFile)) devPort = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]);
    }
    if (!devPort) throw new Error('DevToolsActivePort never appeared');

    // find the page target
    let target = null;
    for (let i = 0; i < 50 && !target; i++) {
      await sleep(100);
      const list = await new Promise((res, rej) => {
        http.get('http://127.0.0.1:' + devPort + '/json/list', r => {
          let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { res([]); } });
        }).on('error', () => res([]));
      });
      target = list.find(t => t.type === 'page');
    }
    if (!target) throw new Error('no page target');

    ws = new WS(target.webSocketDebuggerUrl);
    await ws.connect();
    ws.on(m => {
      if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) {
        consoleErrors.push((m.params.args || []).map(a => a.value !== undefined ? a.value : a.description).join(' '));
      }
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        pageExceptions.push(d.exception && d.exception.description || d.text);
      }
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
        logErrors.push(m.params.entry.text + ' ' + (m.params.entry.url || ''));
      }
      if (m.method === 'Network.requestWillBeSent') {
        const u = m.params.request.url;
        if (!u.startsWith(base) && !u.startsWith('data:') && !u.startsWith('blob:') && !u.startsWith('about:') && u !== 'about:blank') {
          externalReqs.push(u);
        }
      }
    });
    for (const dom of ['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable']) await ws.send(dom);

    const runViewport = async (w, h, mobile, full) => {
      console.log('--- viewport ' + w + 'x' + h + (mobile ? ' mobile' : ''));
      await ws.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: !!mobile });
      const loaded = waitEvent(ws, 'Page.loadEventFired', 15000);
      await ws.send('Page.navigate', { url: base + '/index.html' });
      await loaded;
      const rowsReady = await pollEval(ws, "document.getElementById('labTableBody') && document.getElementById('labTableBody').children.length===5", 8000);
      rec('[' + w + '] lab renders 5 doctrine rows', !!rowsReady);

      const checks = await ws.eval(`(function(){
        const out = {};
        out.hidden = document.getElementById('labSection').hidden;
        out.overflowX = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth;
        out.fp = document.getElementById('labFp').textContent;
        out.tc = document.getElementById('labTestCount').textContent;
        out.tn = document.getElementById('labTests').children.length;
        out.rows = document.getElementById('labTableBody').children.length;
        out.circles = document.querySelectorAll('#labChartTL circle[tabindex]').length;
        out.rects = document.querySelectorAll('#labChartProf rect[tabindex]').length;
        out.sel = (document.querySelector('#labTableBody tr[aria-selected="true"]')||{}).dataset;
        out.overlayHidden = document.getElementById('overlay').hidden;
        out.h1 = (document.querySelector('h1')||{textContent:''}).textContent;
        return out;})()`);
      rec('[' + w + '] lab section unhidden when sonar-lab.js loads', checks.hidden === false);
      rec('[' + w + '] zero horizontal overflow', checks.overflowX <= 0, 'overflowX=' + checks.overflowX);
      rec('[' + w + '] comparator rows = 5', checks.rows === 5);
      rec('[' + w + '] TL chart has 3 focusable mode markers', checks.circles === 3, 'circles=' + checks.circles);
      rec('[' + w + '] profile chart has 10 focusable bar markers', checks.rects === 10, 'rects=' + checks.rects);
      rec('[' + w + '] self-test count shows all passing', /^\d+\/\d+$/.test(checks.tc || '') && checks.tc.split('/')[0] === checks.tc.split('/')[1] && Number(checks.tc.split('/')[1]) >= 16, 'count=' + checks.tc);
      rec('[' + w + '] self-test list has >=16 rows', checks.tn >= 16, 'rows=' + checks.tn);
      rec('[' + w + '] game boots to standby overlay', checks.overlayHidden === false && checks.h1 === 'Signal Lost');
      const digestOk = /^[0-9a-f]{64}$/.test(checks.fp || '');
      rec('[' + w + '] on-page SHA-256 fingerprint is 64-hex', digestOk);

      // digest parity: the same digest must sit in JSON, CSV header, MD footer
      const L = require(path.join(ROOT, 'sonar-lab.js'));
      const st = await ws.eval("(function(){return {seed:Number(document.getElementById('labSeed').value), doctrine:'adaptive-stealth', freqKhz:Number(document.getElementById('labFreq').value), predSens:Number(document.getElementById('labPred').value)};})()");
      const pay = L.payloadFor(st);
      rec('[' + w + '] page fingerprint equals Node digest', checks.fp === pay.sha256, checks.fp && checks.fp.slice(0, 12));

      if (full) {
        // first screen before any interaction: the proof strip must carry
        // figures computed by sonar-lab.js, and standby must read as standby
        const proof = await ws.eval("(function(){const t=function(id){return document.getElementById(id).textContent;};return {hidden:document.getElementById('proofStrip').hidden,ping:t('proofPing'),silent:t('proofSilent'),orderHidden:document.getElementById('diveOrder').hidden,stops:document.getElementById('diveTrack').children.length,mode:t('modeTxt')};})()");
        const toMetres = (v) => Number(String(v).replace(/,/g, ''));
        rec('[' + w + '] proof strip shows live model figures', proof.hidden === false && /^\d{1,3}(,\d{3})*$/.test(proof.ping) && /^\d{1,3}(,\d{3})*$/.test(proof.silent) && toMetres(proof.silent) < toMetres(proof.ping), 'ping=' + proof.ping + ' m silent=' + proof.silent + ' m');
        rec('[' + w + '] standby briefing and dive track render', proof.orderHidden === false && proof.stops === 3 && proof.mode === 'Standby', 'steps=' + proof.stops + ' mode=' + proof.mode);

        // real click on a doctrine row (beacon-hopper = row 4)
        const okRow = await clickEl(ws, '#labTableBody tr:nth-child(4)');
        rec('[' + w + '] real click lands on doctrine row 4', !!(okRow && !okRow.blocked), okRow && okRow.blocked ? 'hit-test blocked at ' + okRow.x + ',' + okRow.y : '');
        await sleep(120);
        const selNow = await ws.eval("(document.querySelector('#labTableBody tr[aria-selected=\"true\"]')||{dataset:{}}).dataset.doctrine");
        rec('[' + w + '] row click selects beacon-hopper', selNow === 'beacon-hopper', String(selNow));
        const det = await ws.eval("document.getElementById('labDetail').textContent");
        rec('[' + w + '] detail line updates on row pick', /Beacon Hopper/.test(det || ''));

        // real click on an SVG TL marker (ping = last of the three circles)
        const okMk = await clickEl(ws, '#labChartTL circle[data-mode="ping"]');
        rec('[' + w + '] real click lands on TL ping marker', !!(okMk && !okMk.blocked), okMk && okMk.blocked ? 'hit-test blocked' : '');
        await sleep(80);
        const det2 = await ws.eval("document.getElementById('labDetail').textContent");
        rec('[' + w + '] marker click reports ping radius', /Active ping/i.test(det2 || ''));

        // real click on a profile chart bar (first doctrine sig bar)
        const okBar = await clickEl(ws, '#labChartProf rect[data-doctrine="aggressive-ping"]');
        rec('[' + w + '] real click lands on profile bar', !!(okBar && !okBar.blocked), okBar && okBar.blocked ? 'hit-test blocked' : '');

        // verify + tamper buttons
        await clickEl(ws, '#labVerify');
        await sleep(120);
        const stVerify = await ws.eval("document.getElementById('labStatus').textContent");
        rec('[' + w + '] verify button reports integrity match', /verified/i.test(stVerify || ''), (stVerify || '').slice(0, 60));
        await clickEl(ws, '#labTamper');
        await sleep(120);
        const stTamper = await ws.eval("document.getElementById('labStatus').textContent");
        rec('[' + w + '] tamper demo reports digest mismatch', /rejected|mismatch/i.test(stTamper || ''), (stTamper || '').slice(0, 60));

        // self-test runner button re-runs cleanly
        await clickEl(ws, '#labRun');
        await sleep(400);
        const tc2 = await ws.eval("document.getElementById('labTestCount').textContent");
        rec('[' + w + '] self-test runner re-reports all passing', /^\d+\/\d+$/.test(tc2 || '') && tc2.split('/')[0] === tc2.split('/')[1], 'count=' + tc2);

        // change seed via real input events, then Run missions re-digests
        await ws.eval("(function(){const s=document.getElementById('labSeed'); s.focus(); s.value='4242'; s.dispatchEvent(new Event('change',{bubbles:true})); return true;})()");
        await sleep(400);
        const fp2 = await ws.eval("document.getElementById('labFp').textContent");
        rec('[' + w + '] seed change recomputes fingerprint', /^[0-9a-f]{64}$/.test(fp2 || '') && fp2 !== checks.fp);

        // #sl= hash restore: encode a non-default state, write hash, real reload
        const hash = L.encodeStateHash({ seed: 4242, doctrine: 'beacon-hopper', freqKhz: 7.5, predSens: 2.5 });
        await ws.eval("location.hash = " + JSON.stringify(hash) + "; true");
        const reloaded = waitEvent(ws, 'Page.loadEventFired', 15000);
        await ws.send('Page.reload', { ignoreCache: true });
        await reloaded;
        await pollEval(ws, "document.getElementById('labTableBody') && document.getElementById('labTableBody').children.length===5", 8000);
        const rest = await ws.eval(`(function(){return {
          seed: document.getElementById('labSeed').value,
          freq: document.getElementById('labFreq').value,
          pred: document.getElementById('labPred').value,
          sel: (document.querySelector('#labTableBody tr[aria-selected="true"]')||{dataset:{}}).dataset.doctrine
        };})()`);
        rec('[' + w + '] #sl= reload restores seed', String(rest.seed) === '4242', 'seed=' + rest.seed);
        rec('[' + w + '] #sl= reload restores frequency', String(rest.freq) === '7.5', 'freq=' + rest.freq);
        rec('[' + w + '] #sl= reload restores sensitivity', String(rest.pred) === '2.5', 'pred=' + rest.pred);
        rec('[' + w + '] #sl= reload restores doctrine', rest.sel === 'beacon-hopper', 'sel=' + rest.sel);
      }
    };

    await runViewport(1440, 900, false, true);
    await runViewport(390, 844, true, false);

    // graceful fallback: with sonar-lab.js blocked the lab must hide
    await ws.send('Network.setBlockedURLs', { urls: ['*sonar-lab.js*'] });
    const rel3 = waitEvent(ws, 'Page.loadEventFired', 15000);
    await ws.send('Page.navigate', { url: base + '/index.html' });
    await rel3;
    const hid = await pollEval(ws, "document.getElementById('labSection') && document.getElementById('labSection').hidden === true", 4000);
    rec('lab hides gracefully when sonar-lab.js is missing', hid === true);
    const overlayStill = await ws.eval("document.getElementById('overlay') && document.getElementById('overlay').hidden === false");
    rec('game still boots without sonar-lab.js', overlayStill === true);
    const proofHidden = await ws.eval("document.getElementById('proofStrip') && document.getElementById('proofStrip').hidden === true");
    rec('proof strip hides when sonar-lab.js is missing', proofHidden === true);
    await ws.send('Network.setBlockedURLs', { urls: [] });

    rec('zero console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
    rec('zero page exceptions', pageExceptions.length === 0, pageExceptions.slice(0, 3).join(' | '));
    // the blocked sonar-lab.js request legitimately logs one net::ERR_BLOCKED entry
    const realLogErrors = logErrors.filter(e => !/sonar-lab\.js|ERR_BLOCKED/i.test(e));
    rec('zero log-level errors (expected blocked-script entry ignored)', realLogErrors.length === 0, realLogErrors.slice(0, 3).join(' | '));
    rec('zero external network requests', externalReqs.length === 0, externalReqs.slice(0, 3).join(' | '));
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
    if (browser) {
      try { browser.kill('SIGTERM'); } catch (e) {}
      await Promise.race([new Promise(r => browser.once('exit', r)), sleep(3000)]);
      try { browser.kill('SIGKILL'); } catch (e) {}
    }
    try { server.close(); } catch (e) {}
    await sleep(300);
    try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch (e) {}
  }

  // verify cleanup: no stray process bound to our profile, no scratch dir
  let strays = '';
  try { strays = execSync('pgrep -fl "sls-audit-' + process.pid + '" 2>/dev/null || true').toString().trim(); } catch (e) {}
  rec('zero stray audit processes', strays === '');
  const leftovers = fs.existsSync(SCRATCH);
  rec('zero /tmp/sls-audit-* leftovers', !leftovers);

  console.log('---');
  console.log('checks: ' + results.length + ', failures: ' + failures.length);
  if (failures.length) { console.log('FAILED:', failures.join(' || ')); process.exit(1); }
  console.log('BROWSER AUDIT CLEAN');
  process.exit(0);
})().catch(e => {
  console.log('AUDIT ERROR:', e && e.stack || e);
  try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch (e2) {}
  process.exit(2);
});
