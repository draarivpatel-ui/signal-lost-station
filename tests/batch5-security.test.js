const test = require("node:test");
const assert = require("node:assert/strict");
const lab = require("../sonar-lab.js");

test("batch5 csv formula hardening", () => {
  const csv = lab.csvCell;

const payloads = ["\u200b=cmd", "\u061c+cmd", " \u200b@cmd", "\ufeff=cmd"];
for (const payload of payloads) {
  const cell = csv(payload);
  assert.ok(cell.startsWith("'") || cell.startsWith("\"'"), payload + " stayed live");
}
assert.equal(csv(-12.5), "-12.5");
assert.equal(csv("plain"), "plain");
});

test('batch5 strict bookmark bytes reject surrogate utf8 and non-canonical base64 padding bits', () => {
  assert.equal(lab.utf8Decode(new Uint8Array([0xed, 0xa0, 0x80])), null);
  assert.equal(lab.b64urlDecode('YR'), null);
  assert.equal(lab.b64urlDecode('YWF'), null);
  assert.deepEqual(Array.from(lab.b64urlDecode('YQ')), [97]);
  assert.deepEqual(Array.from(lab.b64urlDecode('YWE')), [97, 97]);
  assert.equal(lab.decodeStateHash('#sl=' + lab.b64urlEncode('{"v":1,"s":42}')).seed, 42);
});
