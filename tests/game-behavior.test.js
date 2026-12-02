'use strict';
// Behavioral smoke tests: the whole page script runs under node:vm with a
// stub DOM. Canvas contexts are no-op proxies, requestAnimationFrame is
// captured so tests can step frames by hand, and keyboard events go through
// the real window listener. This drives the actual game state machine.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function ctxStub(w, h) {
  const returns = {
    createImageData: (a, b) => ({ data: new Uint8ClampedArray((a || w) * (b || h) * 4), width: a || w, height: b || h }),
    getImageData: (a, b, c, d) => ({ data: new Uint8ClampedArray((c || 1) * (d || 1) * 4), width: c || 1, height: d || 1 }),
    measureText: () => ({ width: 10 }),
    createRadialGradient: () => ({ addColorStop() { } }),
    createLinearGradient: () => ({ addColorStop() { } }),
    createPattern: () => ({}),
  };
  const base = { canvas: { width: w, height: h }, globalAlpha: 1 };
  return new Proxy(base, {
    get(t, k) {
      if (k in t) return t[k];
      if (k in returns) return returns[k];
      return () => undefined;
    },
    set(t, k, v) { t[k] = v; return true; },
  });
}

function makeElement(tag, id) {
  const el = {
    tagName: (tag || 'div').toUpperCase(),
    id: id || '',
    children: [],
    attrs: {},
    style: {},
    dataset: {},
    className: '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    disabled: false,
    value: '',
    width: 920,
    height: 128,
    _ctx: null,
    _l: {},
    appendChild(c) { if (c && typeof c === 'object') c._parent = el; this.children.push(c); return c; },
    append(...cs) { cs.forEach(c => { if (c && typeof c === 'object') c._parent = el; }); this.children.push(...cs); },
    prepend(c) { if (c && typeof c === 'object') c._parent = el; this.children.unshift(c); return c; },
    insertBefore(c) { if (c && typeof c === 'object') c._parent = el; this.children.unshift(c); return c; },
    remove() {
      if (el._parent) {
        const i = el._parent.children.indexOf(el);
        if (i !== -1) el._parent.children.splice(i, 1);
      }
    },
    get firstElementChild() {
      if (!el.children[0]) el.children.push(makeElement('i'));
      return el.children[0];
    },
    get firstChild() {
      return el.children[0] || null;
    },
    get lastChild() {
      return el.children[el.children.length - 1] || null;
    },
    querySelector() { return makeElement('span'); },
    querySelectorAll() { return []; },
    addEventListener(t, f) { (this._l[t] = this._l[t] || []).push(f); },
    removeEventListener() { },
    dispatch(t, e) { (this._l[t] || []).forEach(f => f(e)); },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] === undefined ? null : this.attrs[k]; },
    removeAttribute(k) { delete this.attrs[k]; },
    classList: null,
    focus() { doc.activeElement = el; },
    blur() { if (doc.activeElement === el) doc.activeElement = doc.body; },
    click() { el.dispatch('click', { detail: 1, currentTarget: el, target: el, preventDefault() { }, button: 0 }); },
    getContext() { if (!el._ctx) el._ctx = ctxStub(el.width, el.height); return el._ctx; },
    getBoundingClientRect() { return { left: 0, top: 0, width: el.width, height: el.height }; },
    contains(n) { if (n === el) return true; return el.children.some(c => c.contains && c.contains(n)); },
    insertAdjacentHTML() { },
    closest() { return null; },
  };
  el.classList = {
    add() { }, remove() { },
    toggle() { }, contains() { return false; },
  };
  el.classList.toggle = () => { };
  return el;
}

let doc;
const els = new Map();
const storage = new Map();
const rafQueue = [];
let nowMs = 0;

function boot(presetStorage) {
  els.clear(); rafQueue.length = 0; storage.clear(); nowMs = 0;
  if (presetStorage) for (const k in presetStorage) storage.set(k, presetStorage[k]);
  doc = {
    activeElement: null,
    body: makeElement('body', 'body'),
    hidden: false,
    getElementById(id) {
      if (!els.has(id)) els.set(id, makeElement('div', id));
      return els.get(id);
    },
    createElement(tag) { return makeElement(tag); },
    querySelector() { return makeElement('div'); },
    querySelectorAll() { return []; },
    addEventListener() { },
  };
  const win = {
    _l: {},
    addEventListener(t, f) { (win._l[t] = win._l[t] || []).push(f); },
    removeEventListener() { },
    dispatch(t, e) { (win._l[t] || []).forEach(f => f(e)); },
    innerWidth: 1280,
    innerHeight: 800,
    location: { search: '?seed=7', href: '' },
    AudioContext: undefined,
    webkitAudioContext: undefined,
  };
  doc.activeElement = doc.body;
  const ctx = {
    window: win,
    document: doc,
    location: win.location,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    },
    performance: { now: () => nowMs },
    requestAnimationFrame: f => { rafQueue.push(f); return rafQueue.length; },
    cancelAnimationFrame() { },
    setTimeout: (f) => { f(); return 0; },
    clearTimeout() { },
    URLSearchParams,
    matchMedia: q => ({ matches: !!(presetStorage && presetStorage.__rm) && q.includes('reduce'), addEventListener() { }, removeEventListener() { } }),
    ResizeObserver: class { constructor(cb) { this.cb = cb; } observe() { } unobserve() { } disconnect() { } },
    IntersectionObserver: class { observe() { } unobserve() { } disconnect() { } },
    console,
    Math, JSON, Number, String, Object, Array, Set, Map, Uint8ClampedArray, Date, parseInt, parseFloat, isNaN, Promise,
    HTMLButtonElement: class { },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(script, ctx);
  return { win, doc, frames: (n, step) => {
    for (let i = 0; i < (n || 1); i++) {
      const cb = rafQueue.shift();
      if (!cb) break;
      nowMs += (step === undefined ? 50 : step);
      cb(nowMs);
    }
  }, key: (code, opts) => {
    const e = Object.assign({ code, target: doc.body, repeat: false, metaKey: false, ctrlKey: false, altKey: false, preventDefault() { } }, opts || {});
    win.dispatch('keydown', e);
  } };
}

test('page boots to the standby overlay with Begin dive', () => {
  const { doc } = boot();
  assert.equal(doc.getElementById('overlay').hidden, false);
  assert.equal(doc.getElementById('overlayTitle').textContent, 'Signal lost');
  assert.equal(doc.getElementById('startBtn').textContent, 'Begin dive');
});

test('a key press starts the dive and hides the overlay', () => {
  const { doc, key } = boot();
  key('Space');
  assert.equal(doc.getElementById('overlay').hidden, true);
});

test('pinging drains but never drives the battery negative', () => {
  const { doc, key, frames } = boot();
  key('Space'); // start
  const bat = () => Number(doc.getElementById('batTxt').textContent.replace('%', ''));
  // 19 pings at 5.5 each empties the tank from 100; step frames for cooldown.
  for (let i = 0; i < 30; i++) { key('Space'); frames(8); }
  assert.ok(bat() >= 0, 'battery display went below zero: ' + bat());
  assert.equal(bat(), Math.max(0, bat()));
});

test('spectro axis labels stay inside the frame', () => {
  const { doc } = boot();
  const spec = doc.getElementById('spectro');
  const tops = spec.children.filter(c => c.className === 'axis').map(c => Number(c.style.top.replace('%', '')));
  assert.equal(tops.length, 4);
  for (const t of tops) {
    assert.ok(t >= 6 && t <= 94, 'axis label clipped: ' + t + '%');
  }
});

test('keys off disables single-key shortcuts (WCAG 2.1.4)', () => {
  const { doc, key } = boot();
  doc.getElementById('keysBtn').click();
  assert.equal(doc.getElementById('keysState').textContent, 'off');
  assert.equal(storage.get('slr09-keys'), '0');
  // With keys off, pressing Space on the page does not start the dive.
  key('Space');
  assert.equal(doc.getElementById('overlay').hidden, false);
  // Buttons still work: Enter on the focused start button starts the dive.
  doc.getElementById('startBtn').dispatch('keydown', { code: 'Enter', target: doc.getElementById('startBtn'), preventDefault() { } });
  doc.getElementById('startBtn').click();
  assert.equal(doc.getElementById('overlay').hidden, true);
  // Turn keys back on and a key press restarts normally.
  doc.getElementById('keysBtn').click();
  assert.equal(doc.getElementById('keysState').textContent, 'on');
});

test('keys-off state persists to storage', () => {
  const { doc } = boot({ 'slr09-keys': '0' });
  assert.equal(doc.getElementById('keysBtn').getAttribute('aria-pressed'), 'false');
  assert.equal(doc.getElementById('keysState').textContent, 'off');
});

test('action buttons are disabled outside PLAYING', () => {
  const { doc, key, frames } = boot();
  // Standby: ping, silent and decoy would do nothing, so they are disabled.
  assert.equal(doc.getElementById('pingBtn').disabled, true);
  assert.equal(doc.getElementById('silentBtn').disabled, true);
  assert.equal(doc.getElementById('decoyBtn').disabled, true);
  key('Space'); // dive starts
  frames(3);
  assert.equal(doc.getElementById('pingBtn').disabled, false);
  assert.equal(doc.getElementById('silentBtn').disabled, false);
  assert.equal(doc.getElementById('decoyBtn').disabled, false);
});

test('global game keys do not fire from editable controls or the lab', () => {
  const { doc, key } = boot();
  const input = { tagName: 'INPUT' };
  key('ArrowUp', { target: input });
  assert.equal(doc.getElementById('overlay').hidden, false, 'ArrowUp inside an input started the dive');

  const row = { tagName: 'TR', closest: (sel) => sel === '#labSection' ? row : null };
  key('Enter', { target: row });
  assert.equal(doc.getElementById('overlay').hidden, false, 'Enter on a lab row started the dive');
});

test('reduced-motion path runs without errors', () => {
  const { key, frames } = boot({ __rm: true });
  key('Space');
  key('Space'); // ping
  frames(20);
  key('KeyG'); // decoy
  frames(20);
  // Reaching this point without a thrown error is the assertion.
});
