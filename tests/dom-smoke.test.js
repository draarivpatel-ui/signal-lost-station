const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const htmlPath = path.join(root, 'index.html');
const readmePath = path.join(root, 'README.md');
const html = fs.readFileSync(htmlPath, 'utf8');
const readme = fs.readFileSync(readmePath, 'utf8');
const css = html;

test('index.html starts with DOCTYPE and sets lang="en"', () => {
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<html[^>]+lang="en"/i);
});

test('head includes charset, viewport, title, and description meta', () => {
  assert.match(html, /<meta\s+charset="utf-8"/i);
  assert.match(html, /<meta\s+name="viewport"[^>]+width=device-width/i);
  assert.match(html, /<title>[^<]{10,}<\/title>/i);
  assert.match(html, /<meta\s+name="description"[^>]+content="[^"]{30,}"/i);
});

test('head includes complete OpenGraph and Twitter meta tags plus inline SVG favicon', () => {
  assert.match(html, /<meta\s+property="og:title"[^>]+content="[^"]+"/i);
  assert.match(html, /<meta\s+property="og:description"[^>]+content="[^"]+"/i);
  assert.match(html, /<meta\s+property="og:type"[^>]+content="website"/i);
  assert.match(html, /<meta\s+property="og:url"[^>]+content="https:\/\/aariv\.xyz\/signal-lost-station\/"/i);
  assert.match(html, /<meta\s+name="twitter:card"[^>]+content="summary"/i);
  assert.match(html, /<link\s+rel="icon"[^>]+href="data:image\/svg\+xml/i);
});

test('skip-link targets matching main landmark id and noscript fallback is present', () => {
  assert.match(html, /<a\s+class="[^"]*skip-link[^"]*"\s+href="#main-content">Skip to main content<\/a>/);
  assert.match(html, /<main[^>]+id="main-content"/);
  assert.match(html, /<noscript>[\s\S]+?<\/noscript>/i);
});

test('document has exactly one h1 and follows logical heading hierarchy', () => {
  const h1s = html.match(/<h1\b/gi) || [];
  assert.strictEqual(h1s.length, 1, `Expected 1 <h1>, found ${h1s.length}`);
  const headings = [...html.matchAll(/<h([1-6])\b/gi)].map(m => Number(m[1]));
  assert.strictEqual(headings[0], 1, 'First heading must be h1');
  for (let i = 1; i < headings.length; i++) {
    assert.ok(headings[i] - headings[i - 1] <= 1, `Heading jumped from h${headings[i - 1]} to h${headings[i]}`);
  }
});

test('all DOM id attributes in index.html are unique', () => {
  const htmlWithoutScripts = html.replace(/<script[\s\S]*?<\/script>/gi, '');
  const ids = [...htmlWithoutScripts.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  assert.ok(ids.length >= 5, 'Expected at least 5 id attributes in DOM');
  const seen = new Set();
  for (const id of ids) {
    assert.ok(!seen.has(id), `Duplicate DOM id found: ${id}`);
    seen.add(id);
  }
});

test('CSS includes overflow-x clip, focus-visible ring, prefers-reduced-motion, and tabular-nums', () => {
  assert.match(css, /overflow-x:\s*clip/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /font-variant-numeric:\s*tabular-nums/);
});

test('repository contains zero em-dashes, en-dashes, emojis, or personal contact leaks', () => {
  const dashRegex = /[\u2013\u2014]/;
  const emojiRegex = /[\u{1F300}-\u{1FAFF}]/u;
  assert.ok(!dashRegex.test(html), 'index.html contains an en-dash or em-dash');
  assert.ok(!dashRegex.test(readme), 'README.md contains an en-dash or em-dash');
  assert.ok(!emojiRegex.test(html), 'index.html contains an emoji');
  assert.ok(!emojiRegex.test(readme), 'README.md contains an emoji');
  assert.ok(!/[a-z0-9._%+-]+@gmail\.com/i.test(html + readme), 'Personal email leaked');
});

test('sonar scope, hydrophone compass, spectrogram, audio synthesizer, and station list exist', () => {
  for (const id of ['clockTxt', 'muteBtn', 'scope', 'sonar', 'overlay', 'startBtn', 'log', 'compass', 'brgTxt', 'rngTxt', 'sigTxt', 'stationList', 'batMeter', 'sigMeter', 'spectro', 'spec', 'pingBtn', 'silentBtn', 'decoyBtn', 'restartBtn']) {
    assert.ok(html.includes(`id="${id}"`), `Missing DOM id ${id}`);
  }
  assert.match(html, /AudioContext|webkitAudioContext/);
});

test('bathysphere acoustic simulation includes local font assets and procedural sonar sweep', () => {
  assert.ok(fs.existsSync(path.join(root, 'fonts/VT323-Regular.woff2')));
  assert.ok(fs.existsSync(path.join(root, 'fonts/ShareTechMono-Regular.woff2')));
  assert.match(html, /requestAnimationFrame/);
});

test('single-key shortcuts have an off switch and canvas honors reduced motion', () => {
  // WCAG 2.1.4: every shortcut here is a single character key, so a keys
  // button must exist and persist its state.
  assert.match(html, /id="keysBtn"[^>]+aria-pressed/);
  assert.match(html, /if \(!keysOn\) return/);
  assert.match(html, /localStorage\.setItem\("slr09-keys"/);
  // Canvas animation must check the reduced-motion flag, not only CSS.
  assert.match(html, /matchMedia\("\(prefers-reduced-motion: reduce\)"\)/);
});

test('dpad group is named through a role and touch-only buttons skip tab order', () => {
  assert.match(html, /class="dpad" role="group" aria-label="Steering pad"/);
  const dpad = html.match(/<div class="dpad"[\s\S]*?<\/div>/)[0];
  const tabs = dpad.match(/tabindex="-1"/g) || [];
  assert.strictEqual(tabs.length, 4, 'all four dpad buttons need tabindex=-1');
});

test('doctrine selection refreshes the payload fingerprint used by exports and the share link', () => {
  // The digest covers the selected doctrine, so both pick handlers must
  // route through the selector that rebuilds the payload and rewrites the
  // on-page fingerprint.
  const picks = html.match(/const pick = \(\) => this\.selectDoctrine\(r\.doctrine\);/g) || [];
  assert.strictEqual(picks.length, 2, 'both table and profile selections must refresh the payload');
  assert.match(html, /selectDoctrine\(doctrine\) \{[\s\S]{0,600}this\.payload = this\.L\.payloadFor\(this\.state\);[\s\S]{0,200}\$\("labFp"\)\.textContent = this\.payload\.sha256;/);
});
