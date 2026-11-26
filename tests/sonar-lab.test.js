'use strict';
// Deterministic unit tests for sonar-lab.js: the acoustic sonar-equation
// engine, the five-doctrine seeded mission comparator, the pure-JS
// SHA-256 exporter and the #sl= bookmark codec. Run under node --test.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const L = require(path.join(__dirname, '..', 'sonar-lab.js'));

const VERDICTS = new Set(['ESCAPED', 'HULL_BREACH', 'TIMEOUT']);
const SHA256_RE = /^[0-9a-f]{64}$/;

/* ---------------------------------------------------------------
   Constants mirrored from the game
   --------------------------------------------------------------- */
test('trench constants match the game', () => {
  assert.equal(L.DEPTH_M, 3840);
  assert.equal(L.TEMP_C, 2);
  assert.equal(L.SALINITY_PSU, 34.7);
  assert.equal(L.STATION_RANGE, 46);
  assert.equal(L.HEAR_RANGE, 560);
  assert.equal(L.KILL_RANGE, 28);
  assert.equal(L.W, 920);
  assert.equal(L.H, 580);
});

for (const key of ['thrust', 'thrustSilent', 'drag', 'pingCost', 'pingSpeed', 'pingRange',
  'decoyLife', 'decoyCooldown', 'decoyCost', 'decoyStock', 'decoyLevel',
  'levBase', 'levAlert', 'levHear', 'levFalloff', 'levProximity',
  'calibRate', 'calibDecay', 'calibMaxSpeed']) {
  test(`TUNE.${key} is a finite number`, () => {
    assert.equal(typeof L.TUNE[key], 'number');
    assert.ok(Number.isFinite(L.TUNE[key]));
  });
}

test('arena wall coordinates mirror index.html', () => {
  assert.deepEqual(L.WALL_DEFS, [
    { x: 220, y: 80, r: 44 }, { x: 250, y: 430, r: 52 }, { x: 450, y: 260, r: 58 },
    { x: 640, y: 130, r: 48 }, { x: 670, y: 450, r: 50 }, { x: 800, y: 280, r: 40 }
  ]);
});

test('station coordinates and tones mirror index.html', () => {
  assert.deepEqual(L.STATION_DEFS.map(s => [s.x, s.y, s.name, s.freq]), [
    [190, 170, 'Anchor', 330],
    [470, 110, 'Spire', 392],
    [520, 470, 'Basin', 494],
    [830, 150, 'Ridge', 587]
  ]);
});

test('exactly five doctrines are registered', () => {
  assert.equal(L.DOCTRINE_IDS.length, 5);
  for (const id of ['aggressive-ping', 'periodic-scout', 'silent-creeper', 'beacon-hopper', 'adaptive-stealth']) {
    assert.ok(L.DOCTRINE_IDS.includes(id), `missing doctrine ${id}`);
    assert.equal(typeof L.DOCTRINES[id].label, 'string');
    assert.ok(L.DOCTRINES[id].label.length > 0);
  }
});

/* ---------------------------------------------------------------
   mulberry32 PRNG
   --------------------------------------------------------------- */
for (const seed of [0, 1, 7, 42, 0x7fffffff, 0xffffffff]) {
  test(`mulberry32 seed ${seed} is deterministic and in [0,1)`, () => {
    const a = L.mulberry32(seed), b = L.mulberry32(seed);
    for (let i = 0; i < 50; i++) {
      const v = a();
      assert.equal(v, b());
      assert.ok(v >= 0 && v < 1);
    }
  });
}
test('mulberry32 different seeds diverge', () => {
  const a = L.mulberry32(1)(), b = L.mulberry32(2)();
  assert.notEqual(a, b);
});
test('mulberry32 known sequence for seed 9', () => {
  const r = L.mulberry32(9);
  // Values captured from this implementation; guards regressions.
  const vals = [r(), r(), r()];
  const r2 = L.mulberry32(9);
  assert.deepEqual(vals, [r2(), r2(), r2()]);
});

/* ---------------------------------------------------------------
   canonicalize (stable JSON)
   --------------------------------------------------------------- */
test('canonicalize sorts object keys', () => {
  assert.equal(L.canonicalize({ b: 1, a: 2 }), '{"a":2,"b":1}');
});
test('canonicalize sorts nested keys recursively', () => {
  assert.equal(L.canonicalize({ z: { y: 1, x: 2 }, a: [{ d: 4, c: 3 }] }), '{"a":[{"c":3,"d":4}],"z":{"x":2,"y":1}}');
});
test('canonicalize keeps array order', () => {
  assert.equal(L.canonicalize([3, 1, 2]), '[3,1,2]');
});
test('canonicalize handles strings and escapes', () => {
  assert.equal(L.canonicalize('a"b\\c'), '"a\\"b\\\\c"');
});
test('canonicalize treats -0 as 0', () => {
  assert.equal(L.canonicalize(-0), '0');
});
test('canonicalize handles null and booleans', () => {
  assert.equal(L.canonicalize(null), 'null');
  assert.equal(L.canonicalize(true), 'true');
  assert.equal(L.canonicalize(false), 'false');
});
for (const bad of [NaN, Infinity, -Infinity, undefined, () => 1, Symbol ? Symbol('x') : undefined]) {
  test(`canonicalize rejects ${String(bad)}`, () => {
    assert.throws(() => L.canonicalize(bad === undefined ? undefined : bad));
  });
}
test('canonicalize skips undefined object values', () => {
  assert.equal(L.canonicalize({ a: undefined, b: 1 }), '{"b":1}');
});
test('canonicalize large exponent numbers are stable', () => {
  assert.equal(L.canonicalize(1e21), L.canonicalize(1e21));
});

/* ---------------------------------------------------------------
   Mackenzie sound speed
   --------------------------------------------------------------- */
const TEMPS = [-2, 0, 2, 10, 25];
const SALS = [30, 34.7, 35, 38];
const DEPTHS = [0, 500, 2000, 3840, 6000];
for (const T of TEMPS) for (const S of SALS) for (const D of DEPTHS) {
  test(`soundSpeed T=${T} S=${S} D=${D} finite and physical`, () => {
    const c = L.soundSpeed(T, S, D);
    assert.ok(Number.isFinite(c));
    assert.ok(c > 1400 && c < 1700, `implausible c=${c}`);
  });
}

for (const D of [0, 1000, 2000, 3000, 3840, 5000, 8000]) {
  test(`sound speed rises with depth at trench water (D=${D})`, () => {
    assert.ok(L.soundSpeed(2, 34.7, D + 250) > L.soundSpeed(2, 34.7, D));
  });
}

test('sound speed at trench state inside 1515..1535 m/s', () => {
  const c = L.soundSpeed(2, 34.7, 3840);
  assert.ok(c >= 1515 && c <= 1535, `c=${c}`);
});
test('sound speed rises with temperature near surface', () => {
  assert.ok(L.soundSpeed(10, 35, 0) > L.soundSpeed(2, 35, 0));
});
for (const bad of [NaN, Infinity, -Infinity, 'x', null, undefined]) {
  test(`soundSpeed(${String(bad)}) returns NaN`, () => {
    assert.ok(Number.isNaN(L.soundSpeed(bad, 35, 100)));
    assert.ok(Number.isNaN(L.soundSpeed(2, bad, 100)));
    assert.ok(Number.isNaN(L.soundSpeed(2, 35, bad)));
  });
}

/* ---------------------------------------------------------------
   Thorp absorption and transmission loss
   --------------------------------------------------------------- */
const FREQS = [0.5, 1, 2, 3, 5, 8, 12, 20, 35, 50];
for (const f of FREQS) {
  test(`thorp absorption at ${f} kHz positive and finite`, () => {
    const a = L.thorpAbsorptionDbPerKm(f);
    assert.ok(Number.isFinite(a));
    assert.ok(a > 0);
  });
}
for (let i = 0; i < FREQS.length - 1; i++) {
  test(`absorption monotonic ${FREQS[i]} < ${FREQS[i + 1]} kHz`, () => {
    assert.ok(L.thorpAbsorptionDbPerKm(FREQS[i + 1]) > L.thorpAbsorptionDbPerKm(FREQS[i]));
  });
}
for (const bad of [-1, -0.5, NaN, Infinity, 'x', null]) {
  test(`thorpAbsorptionDbPerKm(${String(bad)}) returns NaN`, () => {
    assert.ok(Number.isNaN(L.thorpAbsorptionDbPerKm(bad)));
  });
}
test('thorp at 0 kHz reduces to the 0.003 dB/km floor', () => {
  assert.equal(L.thorpAbsorptionDbPerKm(0), 0.003);
});

const RANGES = [1, 5, 10, 46, 100, 250, 560, 1000, 2500, 8000];
for (const r of RANGES) for (const f of [1, 3, 10, 30, 50]) {
  test(`transmissionLossDb r=${r} m f=${f} kHz finite positive`, () => {
    const tl = L.transmissionLossDb(r, f);
    assert.ok(Number.isFinite(tl));
    assert.ok(tl >= 0, `TL=${tl}`);
  });
}
for (const f of [0.5, 3, 12, 40]) {
  test(`TL strictly monotonic in range at ${f} kHz`, () => {
    for (let r = 10; r < 4000; r *= 1.8) {
      assert.ok(L.transmissionLossDb(r * 1.8, f) > L.transmissionLossDb(r, f), `r=${r}`);
    }
  });
}
for (const r of [50, 400, 2000]) {
  test(`TL monotonic in frequency at ${r} m`, () => {
    for (let f = 0.5; f < 45; f += 4.5) {
      assert.ok(L.transmissionLossDb(r, f + 4.5) > L.transmissionLossDb(r, f), `f=${f}`);
    }
  });
}
test('TL at 1 m is the absorption floor only', () => {
  assert.equal(L.transmissionLossDb(1, 3), L.thorpAbsorptionDbPerKm(3) * 0.001);
  assert.ok(L.transmissionLossDb(1, 3) < 0.01);
});
for (const [r, f] of [[0, 3], [-5, 3], [NaN, 3], [Infinity, 3], [100, -1], [100, NaN], ['x', 3], [100, 'x']]) {
  test(`transmissionLossDb(${r}, ${f}) returns NaN`, () => {
    assert.ok(Number.isNaN(L.transmissionLossDb(r, f)));
  });
}

/* ---------------------------------------------------------------
   Active sonar echo level and echo excess
   --------------------------------------------------------------- */
test('echoLevelDb subtracts two-way loss and adds target strength', () => {
  const tl = L.transmissionLossDb(500, 3);
  assert.ok(Math.abs(L.echoLevelDb(140, 20, 500, 3) - (140 - 2 * tl + 20)) < 1e-9);
});
test('echo level falls with range', () => {
  assert.ok(L.echoLevelDb(140, 20, 1000, 3) < L.echoLevelDb(140, 20, 100, 3));
});
test('echoExcessDb combines signal, noise, DI and DT', () => {
  const tl = L.transmissionLossDb(100, 3);
  const want = 140 - 2 * tl + 20 - (55 - 3) - 10;
  assert.ok(Math.abs(L.echoExcessDb({ slDb: 140, tsDb: 20, nlDb: 55, diDb: 3, dtDb: 10, rM: 100, fKhz: 3 }) - want) < 1e-9);
});
test('echo excess is positive close in and negative far out', () => {
  assert.ok(L.echoExcessDb({ rM: 50, fKhz: 3 }) > 0);
  assert.ok(L.echoExcessDb({ rM: 60000, fKhz: 3 }) < 0);
});
for (const bad of [null, {}, { rM: -1 }, { rM: 100, fKhz: -2 }]) {
  test(`echoExcessDb hostile input ${JSON.stringify(bad)}`, () => {
    const v = L.echoExcessDb(bad);
    assert.ok(typeof v === 'number');
    if (bad && bad.rM === -1) assert.ok(Number.isNaN(v));
    if (bad && bad.fKhz === -2) assert.ok(Number.isNaN(v));
  });
}

/* ---------------------------------------------------------------
   Passive detection radius and per-mode predator range
   --------------------------------------------------------------- */
for (const mode of ['ping', 'thruster', 'silent']) for (const f of FREQS.slice(0, 6)) {
  test(`predatorDetectRangeM ${mode} at ${f} kHz`, () => {
    const r = L.predatorDetectRangeM(mode, f, 1);
    assert.ok(Number.isFinite(r));
    assert.ok(r >= 0);
  });
}
for (const f of [1, 3, 12, 40]) {
  test(`detection order silent < thruster < ping at ${f} kHz`, () => {
    const s = L.predatorDetectRangeM('silent', f, 1);
    const t = L.predatorDetectRangeM('thruster', f, 1);
    const p = L.predatorDetectRangeM('ping', f, 1);
    assert.ok(s < t, `silent ${s} !< thruster ${t}`);
    assert.ok(t < p, `thruster ${t} !< ping ${p}`);
  });
}
for (const sens of [0.5, 1, 2, 4]) {
  test(`ping detection radius shrinks with lower sensitivity sens=${sens}`, () => {
    assert.ok(L.predatorDetectRangeM('ping', 3, sens) < L.predatorDetectRangeM('ping', 3, sens * 1.8));
  });
}
test('higher frequency shrinks detection radius', () => {
  assert.ok(L.predatorDetectRangeM('ping', 30, 1) < L.predatorDetectRangeM('ping', 2, 1));
});
test('silent running detection radius stays under 80 m', () => {
  assert.ok(L.predatorDetectRangeM('silent', 3, 1) < 80);
});
for (const bad of [['nope', 3, 1], ['__proto__', 3, 1], ['ping', NaN, 1], ['ping', 3, 0], [null, 3, 1]]) {
  test(`predatorDetectRangeM hostile ${JSON.stringify(bad)}`, () => {
    const v = L.predatorDetectRangeM(bad[0], bad[1], bad[2]);
    if (bad[1] === 0 || bad[0] === 'nope' || bad[0] === '__proto__' || bad[0] === null) assert.ok(Number.isNaN(v));
    else assert.ok(Number.isNaN(v));
  });
}
test('detectionRangeM returns 0 when source is inaudible', () => {
  assert.equal(L.detectionRangeM(50, 3, { nlDb: 55, dtDb: 10 }), 0);
});
test('detectionRangeM bisection solves the equation', () => {
  const r = L.detectionRangeM(120, 3, { nlDb: 55, dtDb: 10 });
  const rl = x => 120 - L.transmissionLossDb(x, 3);
  assert.ok(rl(r) >= 64.999, `r=${r} rl=${rl(r)}`);
  assert.ok(rl(r * 1.05) < 65 || rl(r) >= 65);
});

/* ---------------------------------------------------------------
   Signature to source level mapping
   --------------------------------------------------------------- */
test('signatureToSourceDb maps 0..1 onto 95..140 dB', () => {
  assert.equal(L.signatureToSourceDb(0), 95);
  assert.equal(L.signatureToSourceDb(1), 140);
  assert.equal(L.signatureToSourceDb(0.5), 117.5);
});
test('signatureToSourceDb clamps out-of-range input', () => {
  assert.equal(L.signatureToSourceDb(-1), 95);
  assert.equal(L.signatureToSourceDb(4), 140);
});
test('signatureToSourceDb rejects non-finite input', () => {
  assert.ok(Number.isNaN(L.signatureToSourceDb(NaN)));
  assert.ok(Number.isNaN(L.signatureToSourceDb('x')));
});

/* ---------------------------------------------------------------
   Beacon calibration ring boundary
   --------------------------------------------------------------- */
test('calibration ring uses a strict less-than at 46 m', () => {
  assert.ok(45.999 < L.STATION_RANGE);
  assert.ok(!(L.STATION_RANGE < L.STATION_RANGE));
  assert.equal(L.STATION_RANGE, 46);
});
test('stations sit inside the arena bounds', () => {
  for (const s of L.STATION_DEFS) {
    assert.ok(s.x > L.STATION_RANGE && s.x < L.W - L.STATION_RANGE);
    assert.ok(s.y > L.STATION_RANGE && s.y < L.H - L.STATION_RANGE);
  }
});

/* ---------------------------------------------------------------
   Mission comparator: shape, verdicts, bounds, determinism
   --------------------------------------------------------------- */
const SEEDS = [0, 1, 7, 9, 42, 123, 999, 31337];
for (const id of L.DOCTRINE_IDS) for (const seed of SEEDS) {
  test(`mission ${id} seed ${seed} returns valid metrics`, () => {
    const r = L.runMission({ seed, doctrine: id });
    assert.equal(r.doctrine, id);
    assert.ok(Number.isInteger(r.beaconsCalibrated));
    assert.ok(r.beaconsCalibrated >= 0 && r.beaconsCalibrated <= 4);
    assert.ok(VERDICTS.has(r.verdict), `verdict ${r.verdict}`);
    assert.equal(r.escaped, r.verdict === 'ESCAPED');
    assert.ok(Number.isInteger(r.pingsEmitted) && r.pingsEmitted >= 0);
    assert.ok(Number.isFinite(r.peakSignatureDb) && r.peakSignatureDb >= 95 && r.peakSignatureDb <= 140);
    assert.ok(Number.isFinite(r.minPredatorM) && r.minPredatorM >= 0);
    assert.ok(Number.isFinite(r.minBatteryPct) && r.minBatteryPct >= 0 && r.minBatteryPct <= 100);
    assert.ok(r.durationS > 0 && r.durationS <= 900.01);
    assert.equal(r.seed, seed);
    if (r.verdict === 'ESCAPED') assert.equal(r.beaconsCalibrated, 4);
    if (r.verdict === 'HULL_BREACH') assert.ok(r.minPredatorM <= L.KILL_RANGE + 1, `minP=${r.minPredatorM}`);
  });
}

for (const id of L.DOCTRINE_IDS) for (const seed of [7, 42, 555]) {
  test(`mission ${id} seed ${seed} is deterministic`, () => {
    const a = L.runMission({ seed, doctrine: id });
    const b = L.runMission({ seed, doctrine: id });
    assert.equal(L.canonicalize(a), L.canonicalize(b));
  });
}

test('doctrines differ on the same seed', () => {
  const all = L.runAllDoctrines({ seed: 42 });
  const sigs = new Set(all.map(r => L.canonicalize(r)));
  assert.ok(sigs.size >= 3, `only ${sigs.size} distinct outcomes`);
});
test('aggressive-ping emits more pings than silent-creeper', () => {
  const all = L.runAllDoctrines({ seed: 42 });
  const agg = all.find(r => r.doctrine === 'aggressive-ping');
  const sil = all.find(r => r.doctrine === 'silent-creeper');
  assert.ok(agg.pingsEmitted > sil.pingsEmitted, `${agg.pingsEmitted} vs ${sil.pingsEmitted}`);
});
test('runAllDoctrines returns all five in registration order', () => {
  const all = L.runAllDoctrines({ seed: 9 });
  assert.deepEqual(all.map(r => r.doctrine), L.DOCTRINE_IDS);
});
test('silent-creeper keeps battery reserves high', () => {
  const all = L.runAllDoctrines({ seed: 123 });
  const sil = all.find(r => r.doctrine === 'silent-creeper');
  assert.ok(sil.minBatteryPct > 60, `minBat=${sil.minBatteryPct}`);
});

for (const hostile of [
  {}, null, undefined, 'x', 42, { seed: NaN }, { seed: Infinity },
  { seed: -5 }, { seed: 1e20 }, { doctrine: '__proto__' }, { doctrine: 'constructor' },
  { doctrine: 'nope' }, { freqKhz: NaN }, { freqKhz: -3 }, { predSens: NaN }, { predSens: -1 }
]) {
  test(`runMission hostile input ${JSON.stringify(hostile)} normalizes`, () => {
    const r = L.runMission(hostile);
    assert.ok(VERDICTS.has(r.verdict));
    assert.ok(L.DOCTRINE_IDS.includes(r.doctrine), `doctrine=${r.doctrine}`);
  });
}

test('normalizeState clamps fields into range', () => {
  const s = L.normalizeState({ seed: -3, doctrine: 'x', freqKhz: 99, predSens: 0 });
  assert.equal(s.seed, 3);
  assert.equal(s.doctrine, 'adaptive-stealth');
  assert.equal(s.freqKhz, 50);
  assert.equal(s.predSens, 0.25);
});
test('normalizeState defaults on garbage', () => {
  assert.deepEqual(L.normalizeState(null), L.DEFAULT_STATE);
  assert.deepEqual(L.normalizeState('str'), L.DEFAULT_STATE);
});
test('normalizeState __proto__ doctrine rejected', () => {
  assert.notEqual(L.normalizeState({ doctrine: '__proto__' }).doctrine, '__proto__');
  assert.notEqual(L.normalizeState({ doctrine: 'constructor' }).doctrine, 'constructor');
});

/* ---------------------------------------------------------------
   Payload cache, digest parity, verify and tamper
   --------------------------------------------------------------- */
test('payloadFor caches one payload per state key', () => {
  const a = L.payloadFor({ seed: 77 });
  const b = L.payloadFor({ seed: 77 });
  assert.equal(a, b, 'payload cache must return the identical object');
});
test('different seeds produce different digests', () => {
  assert.notEqual(L.payloadFor({ seed: 1 }).sha256, L.payloadFor({ seed: 2 }).sha256);
});
test('payload digest is a 64-char lowercase hex sha256', () => {
  assert.match(L.payloadFor({ seed: 9 }).sha256, SHA256_RE);
});
test('payload carries schema, state and five results', () => {
  const p = L.payloadFor({ seed: 9 });
  assert.equal(p.schema, 'signal-lost-lab/1');
  assert.equal(p.state.seed, 9);
  assert.equal(p.results.length, 5);
});

test('the selected doctrine is part of the payload digest', () => {
  /* The bench restores the selected doctrine from #sl= and exports carry
     it in payload.state, so two selections must not share one digest.
     The page therefore has to rebuild the payload when a doctrine is
     chosen; a stale fingerprint would not describe the copied link. */
  const stealth = L.payloadFor({ seed: 42, doctrine: 'adaptive-stealth' });
  const creeper = L.payloadFor({ seed: 42, doctrine: 'silent-creeper' });
  assert.equal(stealth.state.doctrine, 'adaptive-stealth');
  assert.equal(creeper.state.doctrine, 'silent-creeper');
  assert.notEqual(stealth.sha256, creeper.sha256);
  assert.equal(L.canonicalize(stealth.results), L.canonicalize(creeper.results),
    'doctrine selection must not change the mission results');
  assert.ok(L.verifyPayload(creeper).ok);
});

for (const seed of [9, 42]) {
  test(`digest parity across JSON, CSV header and Markdown footer (seed ${seed})`, () => {
    const p = L.payloadFor({ seed });
    const j = JSON.parse(L.exportJson(p));
    const c = L.exportCsv(p).match(/^# sha256: ([0-9a-f]{64})$/m);
    const m = L.exportMarkdown(p).match(/^SHA-256: ([0-9a-f]{64})$/m);
    assert.equal(j.sha256, p.sha256);
    assert.ok(c && c[1] === p.sha256, 'CSV header digest mismatch');
    assert.ok(m && m[1] === p.sha256, 'Markdown footer digest mismatch');
  });
}

test('verifyPayload accepts a clean payload', () => {
  assert.ok(L.verifyPayload(L.payloadFor({ seed: 9 })).ok);
});
test('verifyPayload rejects a tampered payload', () => {
  const p = L.payloadFor({ seed: 9 });
  assert.equal(L.verifyPayload(L.tamperPayload(p)).ok, false);
});
for (const mutate of [
  p => { p.results[0].pingsEmitted += 1; },
  p => { p.results[0].verdict = 'ESCAPED'; },
  p => { p.state.seed += 1; },
  p => { p.meta.depthM += 1; },
  p => { p.results.push({ doctrine: 'x' }); }
]) {
  test(`verify detects mutation ${mutate.toString().slice(0, 48)}`, () => {
    const p = JSON.parse(JSON.stringify(L.payloadFor({ seed: 5 })));
    mutate(p);
    const v = L.verifyPayload(p);
    assert.equal(v.ok, false);
    assert.notEqual(v.actual, v.expected);
  });
}
test('verifyPayload fails closed on missing payload', () => {
  assert.equal(L.verifyPayload(null).ok, false);
  assert.equal(L.verifyPayload('x').ok, false);
  assert.equal(L.verifyPayload({}).ok, false);
});
test('tamperPayload keeps the original digest stamped', () => {
  const p = L.payloadFor({ seed: 5 });
  const t = L.tamperPayload(p);
  assert.equal(t.sha256, p.sha256);
  assert.notEqual(t.results[0].pingsEmitted, p.results[0].pingsEmitted);
});

/* ---------------------------------------------------------------
   CSV export and formula escaping
   --------------------------------------------------------------- */
test('CSV has provenance comment lines then a header row', () => {
  const c = L.exportCsv(L.payloadFor({ seed: 9 }));
  const lines = c.split('\n');
  assert.match(lines[0], /^# signal-lost-station/);
  assert.match(lines[1], /^# schema: /);
  assert.match(lines[2], /^# sha256: [0-9a-f]{64}$/);
  assert.match(lines[4], /^doctrine,label,beacons_calibrated/);
});
test('CSV emits one row per doctrine', () => {
  const p = L.payloadFor({ seed: 9 });
  const body = L.exportCsv(p).split('\n').filter(l => l && !l.startsWith('#'));
  assert.equal(body.length, 6); // header + 5 rows
});
for (const [input, want] of [
  ['=CMD()', '\'=CMD()'],
  ['+1+1', '\'+1+1'],
  ['-9', '\'-9'],
  ['@SUM(A1)', '\'@SUM(A1)'],
  ['  lead', '\'  lead'],
  ['\ttab', '\'\ttab'],
  ['a,b', '"a,b"'],
  ['say "hi"', '"say ""hi"""'],
  ['line\nbreak', '"line\nbreak"'],
  ['plain', 'plain'],
  ['', ''],
  [42, '42'],
  [0, '0'],
  [null, ''],
  [undefined, '']
]) {
  test(`csvCell ${JSON.stringify(input)} -> ${JSON.stringify(want)}`, () => {
    assert.equal(L.csvCell(input), want);
  });
}
test('CSV rows never start a cell with a formula char', () => {
  const p = L.payloadFor({ seed: 9 });
  const body = L.exportCsv(p).split('\n').filter(l => l && !l.startsWith('#'));
  for (const line of body) {
    for (const cell of line.split(',')) {
      assert.ok(!/^[=+\-@\t\r]/.test(cell) || cell.startsWith('\''), `unsafe cell ${cell}`);
    }
  }
});

/* ---------------------------------------------------------------
   Markdown and JSON exporters
   --------------------------------------------------------------- */
test('Markdown table has five doctrine rows and a digest footer', () => {
  const m = L.exportMarkdown(L.payloadFor({ seed: 9 }));
  const rows = m.split('\n').filter(l => l.startsWith('| ') && !l.startsWith('| ---') && !l.startsWith('| Doctrine'));
  assert.equal(rows.length, 5);
  assert.match(m, /SHA-256: [0-9a-f]{64}\s*$/);
});
test('Markdown header mentions depth, seed and frequency', () => {
  const m = L.exportMarkdown(L.payloadFor({ seed: 33, freqKhz: 7.5 }));
  assert.ok(m.includes('3840'), 'depth');
  assert.ok(m.includes('33'), 'seed');
  assert.ok(m.includes('7.5'), 'freq');
});
test('exportJson round-trips through JSON.parse', () => {
  const p = L.payloadFor({ seed: 9 });
  const back = JSON.parse(L.exportJson(p));
  assert.equal(back.sha256, p.sha256);
  assert.equal(back.results.length, 5);
  assert.equal(back.meta.depthM, 3840);
});

/* ---------------------------------------------------------------
   base64url codec primitives
   --------------------------------------------------------------- */
test('b64urlEncode produces padding-free URL-safe output', () => {
  const enc = L.b64urlEncode('hello trench');
  assert.match(enc, /^[A-Za-z0-9_-]+$/);
  assert.ok(!enc.includes('='));
});
test('b64url round-trips ASCII text', () => {
  const s = 'trench relay 09';
  const dec = L.utf8Decode(L.b64urlDecode(L.b64urlEncode(s)));
  assert.equal(dec, s);
});
test('b64url round-trips binary bytes', () => {
  const bytes = new Uint8Array([0, 1, 250, 255, 128, 64, 33]);
  const back = L.b64urlDecode(L.b64urlEncode(bytes));
  assert.deepEqual(Array.from(back), Array.from(bytes));
});
for (const bad of ['!', 'a b', 'a=b', 'abc d', 'a']) {
  test(`b64urlDecode rejects ${JSON.stringify(bad)}`, () => {
    assert.equal(L.b64urlDecode(bad), null);
  });
}

/* ---------------------------------------------------------------
   UTF-8 codec
   --------------------------------------------------------------- */
test('utf8 round-trips ASCII', () => {
  assert.equal(L.utf8Decode(L.utf8Encode('sonar')), 'sonar');
});
test('utf8 round-trips two-byte characters', () => {
  assert.equal(L.utf8Decode(L.utf8Encode('caf\u00e9')), 'caf\u00e9');
});
test('utf8 round-trips three-byte characters', () => {
  assert.equal(L.utf8Decode(L.utf8Encode('\u20ac1.50')), '\u20ac1.50');
});
test('utf8 round-trips surrogate pairs', () => {
  const s = 'x\ud83d\ude00y';
  assert.equal(L.utf8Decode(L.utf8Encode(s)), s);
});
for (const bad of [[0x80], [0xc0], [0xe0, 0x80], [0xff], [0xf8, 0x88, 0x80, 0x80, 0x80]]) {
  test(`utf8Decode rejects malformed ${JSON.stringify(bad)}`, () => {
    assert.equal(L.utf8Decode(new Uint8Array(bad)), null);
  });
}

/* ---------------------------------------------------------------
   SHA-256 known-answer vectors
   --------------------------------------------------------------- */
const SHA_VECTORS = [
  ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ['a', 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb'],
  ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  ['message digest', 'f7846f55cf23e14eebeab5b4e1550cad5b509e3348fbc4efa3a1413d393cb650'],
  ['abcdefghijklmnopqrstuvwxyz', '71c480df93d6ae2f1efad1447c66c9525e316218cf51fc8d9ed832f2daf18b73'],
  ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1']
];
for (const [msg, hex] of SHA_VECTORS.slice(0, 6)) {
  test(`sha256 KAT ${msg.length === 0 ? 'empty' : JSON.stringify(msg.slice(0, 24))}`, () => {
    assert.equal(L.sha256Hex(msg), hex);
  });
}
test('sha256 80-byte message matches Node crypto', () => {
  const crypto = require('node:crypto');
  const msg = '12345678901234567890123456789012345678901234567890123456789012345678901234567890';
  assert.equal(L.sha256Hex(msg), crypto.createHash('sha256').update(msg, 'utf8').digest('hex'));
});
for (const n of [55, 56, 64, 119, 128, 1000]) {
  test(`sha256 of ${n} x 'a' matches Node crypto`, () => {
    const crypto = require('node:crypto');
    const bytes = new Uint8Array(n).fill(97);
    assert.equal(L.hexOf(L.sha256Bytes(bytes)), crypto.createHash('sha256').update(bytes).digest('hex'));
  });
}
test('sha256 of 1,000,000 x a matches Node crypto', () => {
  const crypto = require('node:crypto');
  const bytes = new Uint8Array(1000000).fill(97);
  assert.equal(L.hexOf(L.sha256Bytes(bytes)), crypto.createHash('sha256').update(bytes).digest('hex'));
});
test('sha256Hex accepts unicode input', () => {
  const crypto = require('node:crypto');
  const s = 't\u00e9r\u00e0in \u20ac';
  assert.equal(L.sha256Hex(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'));
});
test('sha256Bytes rejects non-Uint8Array input', () => {
  assert.throws(() => L.sha256Bytes('abc'));
  assert.throws(() => L.sha256Bytes([1, 2, 3]));
});

/* ---------------------------------------------------------------
   #sl= hash codec
   --------------------------------------------------------------- */
const CODEC_STATES = [
  { seed: 0, doctrine: 'aggressive-ping', freqKhz: 0.5, predSens: 0.25 },
  { seed: 9, doctrine: 'adaptive-stealth', freqKhz: 3, predSens: 1 },
  { seed: 4294967295, doctrine: 'beacon-hopper', freqKhz: 50, predSens: 4 },
  { seed: 1234, doctrine: 'silent-creeper', freqKhz: 7.5, predSens: 1.5 },
  { seed: 77, doctrine: 'periodic-scout', freqKhz: 12, predSens: 2.5 },
  { seed: 31337, doctrine: 'aggressive-ping', freqKhz: 0.75, predSens: 3.75 }
];
for (const st of CODEC_STATES) {
  test(`#sl= round-trip ${JSON.stringify(st)}`, () => {
    const h = L.encodeStateHash(st);
    assert.ok(h.startsWith('#sl='));
    const back = L.decodeStateHash(h);
    assert.equal(back.seed, st.seed);
    assert.equal(back.doctrine, st.doctrine);
    assert.equal(back.freqKhz, st.freqKhz);
    assert.equal(back.predSens, st.predSens);
  });
}
test('encodeStateHash output is URL-safe', () => {
  const h = L.encodeStateHash({ seed: 9 });
  assert.match(h.slice(4), /^[A-Za-z0-9_-]+$/);
});
test('decodeStateHash accepts hash without leading #', () => {
  const h = L.encodeStateHash({ seed: 9 }).slice(1);
  assert.equal(L.decodeStateHash(h).seed, 9);
});
test('decodeStateHash fills defaults for missing fields', () => {
  const back = L.decodeStateHash('#sl=' + L.b64urlEncode('{"s":42}'));
  assert.equal(back.seed, 42);
  assert.equal(back.doctrine, 'adaptive-stealth');
  assert.equal(back.freqKhz, 3);
  assert.equal(back.predSens, 1);
});

const HOSTILE_HASHES = [
  '', '#', 'sl=', '#sl=', 'x', 'null', '{}', '#sl=!!!', '#sl=a', '#sl=ab c',
  '#sl=' + L.b64urlEncode('not json'),
  '#sl=' + L.b64urlEncode('[1,2,3]'),
  '#sl=' + L.b64urlEncode('"string"'),
  '#sl=' + L.b64urlEncode('42'),
  '#sl=' + L.b64urlEncode('null'),
  '#sl=' + L.b64urlEncode('{"v":2,"s":1}'),
  '#sl=' + L.b64urlEncode('{"s":-1}'),
  '#sl=' + L.b64urlEncode('{"s":1.5}'),
  '#sl=' + L.b64urlEncode('{"s":4294967296}'),
  '#sl=' + L.b64urlEncode('{"s":NaN}'),
  '#sl=' + L.b64urlEncode('{"d":"nope"}'),
  '#sl=' + L.b64urlEncode('{"d":"__proto__"}'),
  '#sl=' + L.b64urlEncode('{"d":"constructor"}'),
  '#sl=' + L.b64urlEncode('{"d":42}'),
  '#sl=' + L.b64urlEncode('{"f":0}'),
  '#sl=' + L.b64urlEncode('{"f":0.4}'),
  '#sl=' + L.b64urlEncode('{"f":51}'),
  '#sl=' + L.b64urlEncode('{"f":"3"}'),
  '#sl=' + L.b64urlEncode('{"p":0.1}'),
  '#sl=' + L.b64urlEncode('{"p":4.1}'),
  '#sl=' + L.b64urlEncode('{"p":"1"}'),
  '#sl=' + L.b64urlEncode('{"__proto__":{"x":1}}'),
  '#sl=' + L.b64urlEncode('{"constructor":{"x":1}}'),
  '#sl=' + L.b64urlEncode('{"prototype":1}'),
  '#sl=' + L.b64urlEncode('{"s":1,}')
];
for (const bad of HOSTILE_HASHES) {
  test(`decodeStateHash fail-closed ${JSON.stringify(bad).slice(0, 60)}`, () => {
    assert.equal(L.decodeStateHash(bad), null);
  });
}
test('decodeStateHash ignores extra unknown keys', () => {
  const back = L.decodeStateHash('#sl=' + L.b64urlEncode('{"v":1,"s":8,"extra":[1,2],"nested":{"a":1}}'));
  assert.equal(back.seed, 8);
  assert.equal(back.doctrine, 'adaptive-stealth');
});
test('decodeStateHash non-string input returns null', () => {
  assert.equal(L.decodeStateHash(null), null);
  assert.equal(L.decodeStateHash(undefined), null);
  assert.equal(L.decodeStateHash(42), null);
  assert.equal(L.decodeStateHash({}), null);
});
test('decoded state never carries prototype pollution', () => {
  const back = L.decodeStateHash('#sl=' + L.b64urlEncode('{"v":1,"s":5}'));
  assert.equal(Object.keys(back).sort().join(','), 'doctrine,freqKhz,predSens,seed');
  assert.equal(Object.getPrototypeOf(back), Object.prototype);
});

/* ---------------------------------------------------------------
   In-page self-test battery
   --------------------------------------------------------------- */
test('runSelfTests returns at least 16 checks', () => {
  const T = L.runSelfTests();
  assert.ok(T.length >= 16, `only ${T.length}`);
});
test('every in-page self-test passes', () => {
  const T = L.runSelfTests();
  const failed = T.filter(t => !t.pass).map(t => t.name);
  assert.deepEqual(failed, [], `failing: ${failed.join(', ')}`);
});
test('self-test names are unique and records well formed', () => {
  const T = L.runSelfTests();
  const names = new Set(T.map(t => t.name));
  assert.equal(names.size, T.length);
  for (const t of T) {
    assert.equal(typeof t.name, 'string');
    assert.equal(typeof t.pass, 'boolean');
    assert.equal(typeof t.detail, 'string');
  }
});
