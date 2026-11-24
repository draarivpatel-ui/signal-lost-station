// Regression tests for the 2026-11-24 hardening audit.
// Each test names the failure mode it pins down.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const L = require("../sonar-lab.js");

/* ------------- deterministic export: payload cache poisoning ------------- */

test("payloadFor never serves caller-supplied results for a bare state lookup", () => {
  const state = { seed: 991 };
  const honest = L.runAllDoctrines(state);
  const fake = honest.map((r) => Object.assign({}, r, { verdict: "ESCAPED", escaped: true }));
  L.payloadFor(state, fake);
  const after = L.payloadFor(state);
  assert.deepEqual(
    after.results.map((r) => r.verdict),
    honest.map((r) => r.verdict),
    "a bare payloadFor must recompute (or never cache) caller-supplied rows"
  );
});

test("payloadFor verify chain still accepts a clean payload and rejects tampering", () => {
  const payload = L.payloadFor({ seed: 7 });
  assert.equal(L.verifyPayload(payload).ok, true);
  assert.equal(L.verifyPayload(L.tamperPayload(payload)).ok, false);
});

/* ---------------- accessibility: skip-link target focus ---------------- */

test("skip-link target main is focusable so keyboard focus actually moves", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const m = html.match(/<main[^>]*id="main-content"[^>]*>/);
  assert.ok(m, "main element with id main-content exists");
  assert.ok(/tabindex="-1"/.test(m[0]), 'main must carry tabindex="-1" for the skip link to move focus');
});
