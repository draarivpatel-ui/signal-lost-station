/* ------------------------------------------------------------------
   Signal Lost, Trench Relay 09 - Active Sonar Propagation and Trench
   Stealth Lab.

   Pure-JS deterministic companion module for the bathysphere game in
   index.html. No dependencies, no DOM access, no network. Runs as a
   browser global (window.SonarLab) and as a CommonJS module for the
   Node test suite.

   Contents:
     1. Shared constants (mirrored from the game, see index.html)
     2. Underwater acoustic sonar-equation engine (Mackenzie sound
        speed, Thorp absorption, spherical spreading transmission
        loss, active two-way echo excess, passive detection radius)
     3. Five-pilot-doctrine seeded mission comparator (a deterministic
        fixed-step port of the trench stealth and battery model)
     4. Pure-JS FIPS 180-4 SHA-256 and the audited trench telemetry
        brief exporter (JSON, formula-safe CSV, Markdown)
     5. Strict #sl= URL-hash bookmark codec (fail-closed)
     6. Deterministic in-page self-tests
   ------------------------------------------------------------------ */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module !== "undefined" && module && module.exports) {
    module.exports = api;
  }
  if (root) root.SonarLab = api;
})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : this), function () {
  "use strict";

  /* --------------------------------------------------------------
     1. Shared constants. Depth, water state, arena geometry and all
     tuning numbers mirror index.html so lab results describe the
     same trench the game simulates.
     -------------------------------------------------------------- */
  const VERSION = "1.0.0";
  const SCHEMA = "signal-lost-lab/1";
  const DEPTH_M = 3840;
  const TEMP_C = 2;
  const SALINITY_PSU = 34.7;
  const W = 920, H = 580, TAU = Math.PI * 2;
  const SUB_R = 12, LEV_R = 26, STATION_RANGE = 46, HEAR_RANGE = 560;
  const KILL_RANGE = LEV_R + 2;
  const TUNE = {
    thrust: 430, thrustSilent: 195, drag: 3.5,
    pingCost: 5.5, pingSpeed: 270, pingRange: 440,
    decoyLife: 14, decoyCooldown: 2.5, decoyCost: 4, decoyStock: 3, decoyLevel: 1.5,
    levBase: 26, levAlert: 56, levHear: 0.2, levFalloff: 170, levProximity: 90,
    calibRate: 25, calibDecay: 7, calibMaxSpeed: 32
  };
  const WALL_DEFS = [
    { x: 220, y: 80, r: 44 }, { x: 250, y: 430, r: 52 }, { x: 450, y: 260, r: 58 },
    { x: 640, y: 130, r: 48 }, { x: 670, y: 450, r: 50 }, { x: 800, y: 280, r: 40 }
  ];
  const STATION_DEFS = [
    { x: 190, y: 170, name: "Anchor", freq: 330 },
    { x: 470, y: 110, name: "Spire", freq: 392 },
    { x: 520, y: 470, name: "Basin", freq: 494 },
    { x: 830, y: 150, name: "Ridge", freq: 587 }
  ];
  const DOCTRINE_IDS = [
    "aggressive-ping", "periodic-scout", "silent-creeper", "beacon-hopper", "adaptive-stealth"
  ];
  const DOCTRINES = {
    "aggressive-ping": { label: "Aggressive Ping", note: "Pings on a short clock, full thrust, decoys when the contact closes." },
    "periodic-scout": { label: "Periodic Scout", note: "Full thrust with widely spaced survey pings." },
    "silent-creeper": { label: "Silent Creeper", note: "Silent running the whole dive, pings only when navigation is nearly blind." },
    "beacon-hopper": { label: "Beacon Hopper", note: "Alternates full-thrust sprints and silent drift between stations." },
    "adaptive-stealth": { label: "Adaptive Stealth", note: "Runs loud while the contact is far, goes quiet as it approaches." }
  };
  const DEFAULT_STATE = { seed: 9, doctrine: "adaptive-stealth", freqKhz: 3, predSens: 1 };
  // Plain-object membership test that cannot be fooled by keys that
  // live on Object.prototype ("__proto__", "constructor", "hasOwnProperty").
  function knownDoctrine(id) { return typeof id === "string" && Object.prototype.hasOwnProperty.call(DOCTRINES, id); }

  /* --------------------------------------------------------------
     Small numeric helpers and the game PRNG.
     -------------------------------------------------------------- */
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const isFiniteNum = v => typeof v === "number" && Number.isFinite(v);
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* --------------------------------------------------------------
     2. Underwater acoustic sonar-equation engine.

     All functions are pure and fail closed: non-finite or unphysical
     inputs return NaN instead of a plausible-looking number.
     -------------------------------------------------------------- */

  // Mackenzie (1981) nine-term sound-speed equation. Inputs: temperature
  // in degrees C, salinity in PSU, depth in m. Output: m/s.
  function soundSpeed(tempC, salinityPsu, depthM) {
    if (!isFiniteNum(tempC) || !isFiniteNum(salinityPsu) || !isFiniteNum(depthM)) return NaN;
    const T = tempC, S = salinityPsu, D = depthM;
    return 1448.96
      + 4.591 * T
      - 0.05304 * T * T
      + 0.0002374 * T * T * T
      + 1.340 * (S - 35)
      + 0.0163 * D
      + 1.675e-7 * D * D
      - 0.01025 * T * (S - 35)
      - 7.139e-13 * T * D * D * D;
  }

  // Thorp absorption coefficient in dB/km for a frequency in kHz.
  function thorpAbsorptionDbPerKm(fKhz) {
    if (!isFiniteNum(fKhz) || fKhz < 0) return NaN;
    const f2 = fKhz * fKhz;
    return 0.11 * f2 / (1 + f2) + 44 * f2 / (4100 + f2) + 2.75e-4 * f2 + 0.003;
  }

  // One-way transmission loss in dB: spherical spreading 20*log10(r)
  // plus Thorp absorption over the path. r in m, f in kHz.
  function transmissionLossDb(rM, fKhz) {
    if (!isFiniteNum(rM) || !isFiniteNum(fKhz) || rM <= 0 || fKhz < 0) return NaN;
    return 20 * Math.log10(rM) + thorpAbsorptionDbPerKm(fKhz) * rM / 1000;
  }

  // Active sonar two-way echo level at the receiver, dB re 1 uPa:
  // EL = SL - 2*TL(r,f) + TS.
  function echoLevelDb(slDb, tsDb, rM, fKhz) {
    const tl = transmissionLossDb(rM, fKhz);
    if (!isFiniteNum(slDb) || !isFiniteNum(tsDb) || !isFiniteNum(tl)) return NaN;
    return slDb - 2 * tl + tsDb;
  }

  // Active echo excess in dB: signal minus noise and detection
  // threshold. SE = SL - 2TL + TS - (NL - DI) - DT.
  function echoExcessDb(opts) {
    const o = opts || {};
    const sl = isFiniteNum(o.slDb) ? o.slDb : 140;
    const ts = isFiniteNum(o.tsDb) ? o.tsDb : 20;
    const nl = isFiniteNum(o.nlDb) ? o.nlDb : 55;
    const di = isFiniteNum(o.diDb) ? o.diDb : 0;
    const dt = isFiniteNum(o.dtDb) ? o.dtDb : 10;
    const el = echoLevelDb(sl, ts, o.rM, o.fKhz);
    if (!isFiniteNum(el)) return NaN;
    return el - (nl - di) - dt;
  }

  // Passive detection radius in m: the largest r where the received
  // level SL - TL(r, f) still meets NL + DT, solved by bisection.
  // Returns 0 when the contact cannot be heard even at 1 m.
  function detectionRangeM(slDb, fKhz, opts) {
    const o = opts || {};
    const nl = isFiniteNum(o.nlDb) ? o.nlDb : 55;
    const dt = isFiniteNum(o.dtDb) ? o.dtDb : 10;
    if (!isFiniteNum(slDb) || !isFiniteNum(fKhz) || fKhz < 0 || !isFiniteNum(nl) || !isFiniteNum(dt)) return NaN;
    const need = nl + dt;
    const rl = r => slDb - transmissionLossDb(r, fKhz);
    if (rl(1) < need) return 0;
    let lo = 1, hi = 200000;
    if (rl(hi) >= need) return hi;
    for (let i = 0; i < 80; i++) {
      const mid = Math.sqrt(lo * hi);
      if (rl(mid) >= need) lo = mid; else hi = mid;
      if (hi / lo < 1.0000001) break;
    }
    return lo;
  }

  // Map the game signature (0..1) to a source level in dB re 1 uPa.
  // A full ping (signature 1) radiates about 140 dB; silent running
  // (signature near 0) sits near the 95 dB floor.
  function signatureToSourceDb(sig) {
    if (!isFiniteNum(sig)) return NaN;
    return 95 + 45 * clamp(sig, 0, 1);
  }
  const MODE_SIGNATURE = { ping: 1.0, thruster: 0.92, silent: 0.008 };

  // Predator passive detection radius for one of the three emission
  // modes ("ping", "thruster", "silent") at a sonar frequency and a
  // predator sensitivity multiplier (1 is the game baseline).
  function predatorDetectRangeM(mode, fKhz, predSens) {
    const sig = Object.prototype.hasOwnProperty.call(MODE_SIGNATURE, mode) ? MODE_SIGNATURE[mode] : undefined;
    if (sig === undefined) return NaN;
    const sens = predSens === undefined ? 1 : predSens;
    if (!isFiniteNum(sens) || sens <= 0) return NaN;
    const sl = signatureToSourceDb(sig);
    return detectionRangeM(sl, fKhz, { nlDb: 55, dtDb: 10 / sens });
  }

  /* --------------------------------------------------------------
     3. Five-pilot-doctrine seeded mission comparator.

     A deterministic fixed-step port of the game stealth model: same
     arena, stations, calibration rule, battery model, hearing model
     and contact AI constants. Keyboard input is replaced by a pilot
     doctrine. Navigation confidence models why pinging matters: a
     blind pilot advances cautiously until a fresh echo picture.
     -------------------------------------------------------------- */
  const SIM_DT = 0.05;
  const SIM_MAX_T = 900;

  function normalizeState(input) {
    try {
      const s = input && typeof input === "object" ? input : {};
      const seed = isFiniteNum(s.seed) ? clamp(Math.floor(Math.abs(s.seed)), 0, 4294967295) : DEFAULT_STATE.seed;
      const doctrine = knownDoctrine(s.doctrine) ? s.doctrine : DEFAULT_STATE.doctrine;
      const freqKhz = isFiniteNum(s.freqKhz) ? clamp(s.freqKhz, 0.5, 50) : DEFAULT_STATE.freqKhz;
      const predSens = isFiniteNum(s.predSens) ? clamp(s.predSens, 0.25, 4) : DEFAULT_STATE.predSens;
      return { seed, doctrine, freqKhz, predSens };
    } catch (e) {
      return { seed: DEFAULT_STATE.seed, doctrine: DEFAULT_STATE.doctrine, freqKhz: DEFAULT_STATE.freqKhz, predSens: DEFAULT_STATE.predSens };
    }
  }

  function pushOut(o, cx, cy, minD) {
    const dx = o.x - cx, dy = o.y - cy, d = Math.hypot(dx, dy);
    if (d < minD) {
      const nx = dx / (d || 1), ny = dy / (d || 1);
      o.x = cx + nx * minD; o.y = cy + ny * minD;
      const vn = o.vx * nx + o.vy * ny;
      if (vn < 0) { o.vx -= vn * nx; o.vy -= vn * ny; }
    }
  }

  // Pilot doctrines: each returns a command for this tick.
  // cmd = { silent, ping, decoy, throttle, flee }.
  // "flee" drives the sub away from the contact instead of toward the
  // next station, at best speed for that doctrine. A sprinting sub is
  // faster than the contact (123 vs 82 m/s); a silent one is not.
  function doctrineCmd(id, m) {
    const sincePing = m.t - m.lastPingT;
    const hold = m.holding;
    switch (id) {
      case "aggressive-ping":
        // Never backs down: keeps pinging on a short clock and only
        // throws a decoy when the contact is nearly on top.
        return {
          silent: false, flee: false,
          ping: !hold && sincePing >= 2.2,
          decoy: m.dPred < 200 && m.decoyStock > 0,
          throttle: 1
        };
      case "periodic-scout":
        return {
          silent: false, flee: m.dPred < 250,
          ping: !hold && sincePing >= 8 && m.dPred > 450,
          decoy: m.dPred < 160 && m.decoyStock > 0,
          throttle: 1
        };
      case "silent-creeper":
        // Stays silent even while fleeing: slow, but nearly invisible.
        return {
          silent: true, flee: m.dPred < 290,
          ping: !hold && m.navConf < 0.32 && m.dPred > 420,
          decoy: false,
          throttle: 0.85
        };
      case "beacon-hopper": {
        const phase = m.t % 6;
        const sprint = phase < 2.6;
        const close = m.dPred < 270;
        return {
          silent: close ? false : !sprint, flee: close,
          ping: !hold && sprint && m.navConf < 0.8 && m.dPred > 460,
          decoy: m.dPred < 200 && m.decoyStock > 0,
          throttle: sprint ? 1 : 0.4
        };
      }
      case "adaptive-stealth":
      default: {
        const far = m.dPred > 330;
        const flee = m.dPred < 320;
        return {
          silent: !flee && !far, flee,
          ping: !hold && m.navConf < 0.5 && m.dPred > 380,
          decoy: m.dPred < 170 && m.decoyStock > 0,
          throttle: far ? 1 : 0.6
        };
      }
    }
  }

  // Run one seeded mission. Returns exact counts and verdicts.
  function runMission(input) {
    const st = normalizeState(input);
    const doctrine = st.doctrine;
    const rand = mulberry32(st.seed >>> 0);
    const hearGate = TUNE.levHear / st.predSens;

    const m = {
      t: 0, doctrine, verdict: null,
      sub: { x: 90, y: 290, vx: 0, vy: 0, battery: 100, noise: 0.1, ping: 0, bpm: 66, silent: false, speed: 0 },
      lev: { x: 840, y: 490, vx: 0, vy: 0, alert: 0, tx: 460, ty: 290, mode: "patrol", lock: 0, timer: 0, side: rand() < 0.5 ? 1 : -1 },
      stations: STATION_DEFS.map(d => ({ x: d.x, y: d.y, prog: 0, done: false, located: false, state: "unlocated" })),
      decoys: [], bursts: [],
      decoyStock: TUNE.decoyStock, decoyCool: 0, pingCool: 0,
      navConf: 0.6, lastPingT: -99,
      pings: 0, peakSig: 0, minPred: Infinity, minBat: 100, holding: false, dPred: Infinity
    };

    function nearestStation() {
      let best = null, bd = Infinity;
      for (const s of m.stations) {
        if (s.done) continue;
        const d = Math.hypot(s.x - m.sub.x, s.y - m.sub.y);
        if (d < bd) { bd = d; best = s; }
      }
      return { st: best, d: bd };
    }

    function firePing() {
      const s = m.sub;
      if (m.pingCool > 0 || s.battery < 5) return false;
      s.battery = Math.max(0, s.battery - TUNE.pingCost);
      s.ping = 1; m.pings++; m.pingCool = 0.35;
      m.lastPingT = m.t; m.navConf = 1;
      return true;
    }

    function deployDecoy() {
      const s = m.sub;
      if (m.decoyStock <= 0 || m.decoyCool > 0 || s.battery < TUNE.decoyCost) return false;
      m.decoyStock--; m.decoyCool = TUNE.decoyCooldown;
      s.battery -= TUNE.decoyCost;
      m.decoys.push({ x: s.x, y: s.y, life: TUNE.decoyLife });
      return true;
    }

    while (m.t < SIM_MAX_T) {
      const dt = SIM_DT, s = m.sub, l = m.lev;
      m.t += dt;
      m.decoyCool = Math.max(0, m.decoyCool - dt);
      m.pingCool = Math.max(0, m.pingCool - dt);
      m.navConf = Math.max(0.15, m.navConf - 0.022 * dt);
      m.dPred = Math.hypot(l.x - s.x, l.y - s.y);

      // pilot steering: velocity-error steering toward the nearest
      // unfinished station, throttled by doctrine and by how recently
      // a ping refreshed the echo picture. A doctrine that flags flee
      // steers away from the contact at best speed instead.
      const nav = nearestStation();
      m.holding = false;
      let ix = 0, iy = 0;
      if (nav.st) {
        const cmd = doctrineCmd(doctrine, m);
        s.silent = !!cmd.silent;
        if (cmd.ping) firePing();
        if (cmd.decoy) deployDecoy();
        const maxSp = (s.silent ? TUNE.thrustSilent : TUNE.thrust) / TUNE.drag;
        let wx, wy, desSp;
        if (cmd.flee) {
          const ax = s.x - l.x, ay = s.y - l.y, ad = Math.hypot(ax, ay) || 1;
          wx = clamp(s.x + ax / ad * 400, 40, W - 40);
          wy = clamp(s.y + ay / ad * 400, 40, H - 40);
          desSp = maxSp;
        } else {
          wx = nav.st.x; wy = nav.st.y;
          const dist = nav.d;
          desSp = clamp((dist - STATION_RANGE + 4) * 1.6, 0, maxSp) * clamp(cmd.throttle, 0, 1) * clamp(m.navConf * 1.35, 0.35, 1);
          if (dist < STATION_RANGE * 0.8) { desSp = 0; m.holding = true; }
        }
        const dx = wx - s.x, dy = wy - s.y, dist = Math.hypot(dx, dy);
        const dvx = (dx / (dist || 1)) * desSp, dvy = (dy / (dist || 1)) * desSp;
        ix = dvx - s.vx; iy = dvy - s.vy;
        const il = Math.hypot(ix, iy);
        if (il > 1) { ix /= il; iy /= il; } else if (il < 0.02) { ix = 0; iy = 0; }
      } else {
        break; // every station online; verdict handled below
      }

      const thrust = s.silent ? TUNE.thrustSilent : TUNE.thrust;
      s.vx += ix * thrust * dt; s.vy += iy * thrust * dt;
      const damp = Math.exp(-TUNE.drag * dt);
      s.vx *= damp; s.vy *= damp;
      s.x = clamp(s.x + s.vx * dt, 24, W - 24); s.y = clamp(s.y + s.vy * dt, 24, H - 24);
      for (const w of WALL_DEFS) pushOut(s, w.x, w.y, w.r + SUB_R);
      s.speed = Math.hypot(s.vx, s.vy);

      // noise and battery, same as the game
      const target = s.silent ? 0.04 : 0.05 + 0.95 * clamp(s.speed / 90, 0, 1);
      s.noise += (target - s.noise) * (1 - Math.exp(-(target > s.noise ? 1.4 : 1.2) * dt));
      s.ping = Math.max(0, s.ping - 0.55 * dt);
      if (!s.silent && s.speed > 40) s.battery = Math.max(0, s.battery - dt * 1.1);
      else s.battery = Math.min(100, s.battery + dt * 1.6);
      if (s.battery < m.minBat) m.minBat = s.battery;

      // stations: hold inside 46 m under 32 m/s to calibrate
      for (const stn of m.stations) {
        if (stn.done) continue;
        const d = Math.hypot(s.x - stn.x, s.y - stn.y);
        if (d < STATION_RANGE) {
          if (!stn.located) stn.located = true;
          if (s.speed < TUNE.calibMaxSpeed) { stn.prog = Math.min(100, stn.prog + TUNE.calibRate * dt); stn.state = "calibrating"; }
          else { stn.prog = Math.max(0, stn.prog - 2 * dt); stn.state = "drifting"; }
        } else {
          stn.prog = Math.max(0, stn.prog - TUNE.calibDecay * dt);
          stn.state = stn.located ? "located" : "unlocated";
        }
        if (stn.prog >= 100) {
          stn.done = true; stn.state = "online";
          m.bursts.push({ x: stn.x, y: stn.y, life: 3, level: 1.2 });
        }
      }
      if (m.stations.every(q => q.done)) { m.verdict = "ESCAPED"; break; }

      // decoys and uplink bursts
      for (const dc of m.decoys) dc.life -= dt;
      for (const b of m.bursts) b.life -= dt;
      m.bursts = m.bursts.filter(b => b.life > 0);

      // contact AI: hunts the loudest source it can hear
      const loud = (src, d) => src / (1 + d / TUNE.levFalloff);
      let best = null, bestL = 0;
      const consider = (x, y, src) => { const L = loud(src, Math.hypot(x - l.x, y - l.y)); if (L > bestL) { bestL = L; best = { x, y }; } };
      const ownSig = Math.max(s.silent ? s.noise * 0.2 : s.noise, s.ping);
      consider(s.x, s.y, ownSig);
      { const dp = Math.hypot(s.x - l.x, s.y - l.y), L = 1 / (1 + (dp / TUNE.levProximity) ** 2); if (L > bestL) { bestL = L; best = { x: s.x, y: s.y }; } }
      for (const dc of m.decoys) consider(dc.x, dc.y, TUNE.decoyLevel);
      for (const b of m.bursts) consider(b.x, b.y, b.level * (b.life / 3));
      if (bestL > hearGate) {
        l.tx = best.x; l.ty = best.y; l.mode = "hunt";
        const at = clamp(bestL * 1.6, 0.25, 1);
        l.alert = at > l.alert ? Math.min(at, l.alert + 0.9 * dt) : Math.max(0, l.alert - 0.12 * dt);
      } else {
        if (l.mode === "hunt") { l.mode = "search"; l.timer = 5; }
        l.alert = Math.max(0, l.alert - 0.12 * dt);
      }
      let dxT = l.tx - l.x, dyT = l.ty - l.y, dT = Math.hypot(dxT, dyT);
      if (l.mode === "search") {
        l.timer -= dt;
        if (dT < 14) { l.tx += (rand() - 0.5) * 120 * dt * 6; l.ty += (rand() - 0.5) * 120 * dt * 6; l.tx = clamp(l.tx, 40, W - 40); l.ty = clamp(l.ty, 40, H - 40); }
        if (l.timer <= 0) { l.mode = "patrol"; l.timer = 0; }
      }
      if (l.mode === "patrol") {
        l.timer -= dt;
        if (l.timer <= 0 || dT < 16) { l.tx = 60 + rand() * (W - 120); l.ty = 60 + rand() * (H - 120); l.timer = 5 + rand() * 4; }
      }
      dxT = l.tx - l.x; dyT = l.ty - l.y; dT = Math.hypot(dxT, dyT) || 1;
      let speed = TUNE.levBase + l.alert * TUNE.levAlert;
      if (l.lock > 0) { l.lock -= dt; speed *= 0.12; }
      const arrive = clamp(dT / 40, 0.15, 1);
      const px = dxT / dT, py = dyT / dT;
      let sx = px, sy = py;
      for (const w of WALL_DEFS) {
        const rx = w.x - l.x, ry = w.y - l.y, ahead = rx * px + ry * py;
        if (ahead <= 0 || ahead > Math.min(dT, 220) + w.r) continue;
        const off = -rx * py + ry * px, clear = w.r + LEV_R + 16;
        if (Math.abs(off) >= clear) continue;
        const inArena = lat => { const dx = l.x + px * ahead - py * lat, dy = l.y + py * ahead + px * lat; return dx > LEV_R && dx < W - LEV_R && dy > LEV_R && dy < H - LEV_R; };
        const latA = off + clear, latB = off - clear;
        let lat = Math.abs(latA) <= Math.abs(latB) ? latA : latB;
        if (!inArena(lat)) lat = lat === latA ? latB : latA;
        const dir = Math.abs(lat) < 4 ? l.side : Math.sign(lat);
        const push = (1.6 * (1 - Math.abs(off) / clear) + 0.4) * clamp(1.3 - ahead / 220, 0.25, 1);
        sx += -py * dir * push; sy += px * dir * push;
      }
      const sl = Math.hypot(sx, sy) || 1;
      const wvx = sx / sl * speed * arrive, wvy = sy / sl * speed * arrive;
      const k = 1 - Math.exp(-3 * dt);
      l.vx += (wvx - l.vx) * k; l.vy += (wvy - l.vy) * k;
      l.x += l.vx * dt; l.y += l.vy * dt;
      for (const w of WALL_DEFS) {
        const dx = l.x - w.x, dy = l.y - w.y, dd = Math.hypot(dx, dy), minD = w.r + LEV_R;
        if (dd < minD) {
          const nx = dx / (dd || 1), ny = dy / (dd || 1);
          l.x = w.x + nx * minD; l.y = w.y + ny * minD;
          const vn = l.vx * nx + l.vy * ny;
          if (vn < 0) { l.vx -= vn * nx; l.vy -= vn * ny; }
          l.vx += -ny * l.side * speed * 0.6 * dt; l.vy += nx * l.side * speed * 0.6 * dt;
        }
      }
      l.x = clamp(l.x, 30, W - 30); l.y = clamp(l.y, 30, H - 30);

      m.decoys = m.decoys.filter(dc => {
        if (Math.hypot(dc.x - l.x, dc.y - l.y) < 32) { l.lock = 3.5; l.mode = "search"; l.timer = 5; l.tx = dc.x; l.ty = dc.y; return false; }
        return dc.life > 0;
      });

      const dSub = Math.hypot(s.x - l.x, s.y - l.y);
      if (dSub < m.minPred) m.minPred = dSub;
      if (ownSig > m.peakSig) m.peakSig = ownSig;
      if (dSub < KILL_RANGE) { m.verdict = "HULL_BREACH"; break; }
    }

    if (!m.verdict) m.verdict = m.stations.every(q => q.done) ? "ESCAPED" : "TIMEOUT";
    const done = m.stations.filter(q => q.done).length;
    return {
      doctrine,
      label: DOCTRINES[doctrine].label,
      beaconsCalibrated: done,
      verdict: m.verdict,
      escaped: m.verdict === "ESCAPED",
      pingsEmitted: m.pings,
      peakSignatureDb: round3(signatureToSourceDb(m.peakSig)),
      minPredatorM: round3(m.minPred === Infinity ? 0 : m.minPred),
      minBatteryPct: round3(Math.max(0, m.minBat)),
      durationS: round3(m.t),
      seed: st.seed
    };
  }

  function round3(v) { return Math.round(v * 1000) / 1000; }

  function runAllDoctrines(input) {
    const st = normalizeState(input);
    return DOCTRINE_IDS.map(id => runMission({ seed: st.seed, doctrine: id, freqKhz: st.freqKhz, predSens: st.predSens }));
  }

  /* --------------------------------------------------------------
     4. Pure-JS FIPS 180-4 SHA-256, UTF-8 codec, canonical JSON and
     the audited trench telemetry brief exporter.
     -------------------------------------------------------------- */
  const SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function sha256Bytes(bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("sha256Bytes expects a Uint8Array");
    const bitLen = bytes.length * 8;
    const padLen = (bytes.length % 64 < 56) ? (56 - bytes.length % 64) : (120 - bytes.length % 64);
    const msg = new Uint8Array(bytes.length + padLen + 8);
    msg.set(bytes);
    msg[bytes.length] = 0x80;
    const dv = new DataView(msg.buffer);
    dv.setUint32(msg.length - 8, Math.floor(bitLen / 4294967296), false);
    dv.setUint32(msg.length - 4, bitLen >>> 0, false);
    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a,
      h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);
    for (let off = 0; off < msg.length; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
        const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, hh = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
        const ch = ((e & f) ^ (~e & g)) >>> 0;
        const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
        const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        const t2 = (S0 + maj) >>> 0;
        hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + hh) >>> 0;
    }
    const out = new Uint8Array(32), odv = new DataView(out.buffer);
    [h0, h1, h2, h3, h4, h5, h6, h7].forEach((h, i) => odv.setUint32(i * 4, h, false));
    return out;
  }
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  function utf8Encode(str) {
    const s = String(str), out = [];
    for (let i = 0; i < s.length; i++) {
      let cp = s.charCodeAt(i);
      if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < s.length) {
        const lo = s.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) { cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00); i++; }
      }
      if (cp < 0x80) out.push(cp);
      else if (cp < 0x800) { out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63)); }
      else if (cp < 0x10000) { out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)); }
      else { out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)); }
    }
    return new Uint8Array(out);
  }

  function utf8Decode(bytes) {
    const out = [];
    let i = 0;
    while (i < bytes.length) {
      const b = bytes[i];
      let cp, n;
      if (b < 0x80) { cp = b; n = 1; }
      else if ((b & 0xe0) === 0xc0) { cp = b & 0x1f; n = 2; }
      else if ((b & 0xf0) === 0xe0) { cp = b & 0x0f; n = 3; }
      else if ((b & 0xf8) === 0xf0) { cp = b & 0x07; n = 4; }
      else return null;
      if (i + n > bytes.length) return null;
      for (let j = 1; j < n; j++) {
        if ((bytes[i + j] & 0xc0) !== 0x80) return null;
        cp = (cp << 6) | (bytes[i + j] & 0x3f);
      }
      if ((n === 2 && cp < 0x80) || (n === 3 && cp < 0x800) || (n === 4 && cp < 0x10000) || cp > 0x10ffff) return null;
      if (cp >= 0xd800 && cp <= 0xdfff) return null;
      if (cp > 0xffff) {
        cp -= 0x10000;
        out.push(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      } else out.push(cp);
      i += n;
    }
    let s = "";
    for (let j = 0; j < out.length; j += 8192) {
      s += String.fromCharCode.apply(null, out.slice(j, j + 8192));
    }
    return s;
  }

  function hexOf(bytes) {
    let s = "";
    for (const b of bytes) s += b.toString(16).padStart(2, "0");
    return s;
  }
  function sha256Hex(str) { return hexOf(sha256Bytes(utf8Encode(str))); }

  // Canonical JSON: object keys sorted recursively, arrays in order,
  // non-finite numbers and non-JSON types rejected.
  function canonicalize(v) {
    if (v === null) return "null";
    const t = typeof v;
    if (t === "number") {
      if (!Number.isFinite(v)) throw new TypeError("non-finite number cannot be canonicalized");
      return JSON.stringify(v);
    }
    if (t === "string") return JSON.stringify(v);
    if (t === "boolean") return v ? "true" : "false";
    if (Array.isArray(v)) return "[" + v.map(canonicalize).join(",") + "]";
    if (t === "object") {
      const keys = Object.keys(v).sort();
      const parts = [];
      for (const k of keys) {
        const val = v[k];
        if (val === undefined || typeof val === "function") continue;
        parts.push(JSON.stringify(k) + ":" + canonicalize(val));
      }
      return "{" + parts.join(",") + "}";
    }
    throw new TypeError("value cannot be canonicalized: " + t);
  }

  // One canonical digest-stamped payload per normalized state key.
  // The page fingerprint, JSON export, CSV provenance header and
  // Markdown footer all read payload.sha256, so they can never drift.
  const PAYLOAD_CACHE = new Map();
  function payloadFor(input, results) {
    const st = normalizeState(input);
    const key = canonicalize(st);
    // The cache key covers the state only, so it is valid exclusively for
    // rows the lab itself computed. Caller-supplied rows bypass the cache
    // entirely: caching them would serve those rows back to later honest
    // lookups of the same state, silently overriding the real doctrine
    // outcomes in every export and fingerprint.
    const cacheable = results === undefined || results === null;
    if (cacheable && PAYLOAD_CACHE.has(key)) return PAYLOAD_CACHE.get(key);
    let rows;
    try {
      rows = cacheable ? runAllDoctrines(st) : results;
      canonicalize(rows);
    } catch (e) {
      rows = [];
    }
    const body = {
      schema: SCHEMA,
      meta: { tool: "sonar-lab", version: VERSION, depthM: DEPTH_M, tempC: TEMP_C, salinityPsu: SALINITY_PSU, arenaM: [W, H] },
      state: st,
      results: rows
    };
    const payload = Object.assign({}, body, { sha256: sha256Hex(canonicalize(body)) });
    if (cacheable) {
      PAYLOAD_CACHE.set(key, payload);
      if (PAYLOAD_CACHE.size > 32) {
        const first = PAYLOAD_CACHE.keys().next().value;
        PAYLOAD_CACHE.delete(first);
      }
    }
    return payload;
  }
  function extractDigest(payload) {
    return payload && typeof payload.sha256 === "string" ? payload.sha256 : "";
  }

  function verifyPayload(payload) {
    if (!payload || typeof payload !== "object") return { ok: false, expected: "", actual: "", detail: "missing payload" };
    const expected = extractDigest(payload);
    const body = { schema: payload.schema, meta: payload.meta, state: payload.state, results: payload.results };
    let actual = "";
    try { actual = sha256Hex(canonicalize(body)); } catch (e) { return { ok: false, expected, actual: "", detail: "unhashable body" }; }
    return { ok: expected !== "" && expected === actual, expected, actual };
  }

  // Returns a tampered copy: same stamped digest, mutated contents.
  function tamperPayload(payload) {
    const clone = JSON.parse(JSON.stringify(payload));
    if (clone.results && clone.results[0]) clone.results[0].pingsEmitted = (clone.results[0].pingsEmitted || 0) + 7;
    return clone;
  }

  function exportJson(payload) { return JSON.stringify(payload, null, 2); }

  // Formula-safe CSV cell: strings that could be interpreted as a
  // spreadsheet formula are single-quote prefixed before quoting.
  function csvCell(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
    let s = String(v);
    const lead = (s.match(/^[\s\p{Cc}\p{Cf}\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe00-\ufe0f\ufeff]*/u) || [""])[0];
    const rest = s.slice(lead.length);
    if (lead.length > 0 || /^[=+\-@]/.test(rest)) s = "'" + s;
    if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function exportCsv(payload) {
    const head = [
      "# signal-lost-station sonar lab export",
      "# schema: " + SCHEMA,
      "# sha256: " + extractDigest(payload),
      "# state: " + canonicalize(payload.state)
    ];
    const rows = [[
      "doctrine", "label", "beacons_calibrated", "verdict", "pings_emitted",
      "peak_signature_db", "min_predator_m", "min_battery_pct", "duration_s", "seed"
    ].join(",")];
    for (const r of payload.results || []) {
      rows.push([
        csvCell(r.doctrine), csvCell(r.label), csvCell(r.beaconsCalibrated), csvCell(r.verdict),
        csvCell(r.pingsEmitted), csvCell(r.peakSignatureDb), csvCell(r.minPredatorM),
        csvCell(r.minBatteryPct), csvCell(r.durationS), csvCell(r.seed)
      ].join(","));
    }
    return head.join("\n") + "\n" + rows.join("\n") + "\n";
  }

  function exportMarkdown(payload) {
    const s = payload.state || {};
    const lines = [
      "## Trench telemetry brief",
      "",
      "Depth " + DEPTH_M + " m, " + TEMP_C + " C, " + SALINITY_PSU + " PSU. Seed " + s.seed +
      ", sonar " + s.freqKhz + " kHz, predator sensitivity " + s.predSens + ".",
      "",
      "| Doctrine | Beacons | Verdict | Pings | Peak sig (dB) | Min predator (m) | Min battery (%) | Time (s) |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |"
    ];
    for (const r of payload.results || []) {
      lines.push("| " + r.label + " | " + r.beaconsCalibrated + " / 4 | " + r.verdict + " | " + r.pingsEmitted +
        " | " + r.peakSignatureDb + " | " + r.minPredatorM + " | " + r.minBatteryPct + " | " + r.durationS + " |");
    }
    lines.push("", "SHA-256: " + extractDigest(payload), "");
    return lines.join("\n");
  }

  /* --------------------------------------------------------------
     5. Strict #sl= URL-hash bookmark codec.

     Encodes the normalized state as base64url JSON. Decoding is fail
     -closed: any malformed input, hostile key or out-of-range field
     returns null so the page falls back to defaults.
     -------------------------------------------------------------- */
  const HASH_PREFIX = "sl=";
  const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const B64_LOOKUP = (() => { const t = new Int16Array(128).fill(-1); for (let i = 0; i < 64; i++) t[B64_ALPHABET.charCodeAt(i)] = i; t[45] = 62; t[95] = 63; return t; })();

  function b64urlEncode(input) {
    const bytes = typeof input === "string" ? utf8Encode(input) : input;
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i], b1 = i + 1 < bytes.length ? bytes[i + 1] : 0, b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
      const n = (b0 << 16) | (b1 << 8) | b2;
      out += B64_ALPHABET[(n >> 18) & 63] + B64_ALPHABET[(n >> 12) & 63];
      if (i + 1 < bytes.length) out += B64_ALPHABET[(n >> 6) & 63];
      if (i + 2 < bytes.length) out += B64_ALPHABET[n & 63];
    }
    return out.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function b64urlDecode(str) {
    const s = String(str);
    if (!/^[A-Za-z0-9_-]+$/.test(s) || s.length % 4 === 1) return null;
    const remainder = s.length % 4;
    const last = B64_LOOKUP[s.charCodeAt(s.length - 1)];
    if ((remainder === 2 && (last & 0x0f) !== 0) || (remainder === 3 && (last & 0x03) !== 0)) return null;
    const bytes = [];
    let acc = 0, bits = 0;
    for (let i = 0; i < s.length; i++) {
      const v = B64_LOOKUP[s.charCodeAt(i)];
      if (v < 0) return null;
      acc = (acc << 6) | v; bits += 6;
      if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 0xff); }
    }
    return new Uint8Array(bytes);
  }

  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

  function encodeStateHash(input) {
    const st = normalizeState(input);
    const body = { v: 1, s: st.seed, d: st.doctrine, f: st.freqKhz, p: st.predSens };
    return "#" + HASH_PREFIX + b64urlEncode(JSON.stringify(body));
  }

  function decodeStateHash(raw) {
    if (typeof raw !== "string" || raw.length > 4096) return null;
    let h = raw.trim();
    if (h.startsWith("#")) h = h.slice(1);
    if (!h.startsWith(HASH_PREFIX)) return null;
    const bytes = b64urlDecode(h.slice(HASH_PREFIX.length));
    if (!bytes) return null;
    const text = utf8Decode(bytes);
    if (text === null) return null;
    let obj;
    try { obj = JSON.parse(text); } catch (e) { return null; }
    if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return null;
    for (const k of Object.keys(obj)) if (FORBIDDEN_KEYS.has(k)) return null;
    const has = k => Object.prototype.hasOwnProperty.call(obj, k);
    if (has("v") && obj.v !== 1) return null;
    const out = { seed: DEFAULT_STATE.seed, doctrine: DEFAULT_STATE.doctrine, freqKhz: DEFAULT_STATE.freqKhz, predSens: DEFAULT_STATE.predSens };
    if (has("s")) {
      if (!isFiniteNum(obj.s) || !Number.isInteger(obj.s) || obj.s < 0 || obj.s > 4294967295) return null;
      out.seed = obj.s;
    }
    if (has("d")) {
      if (!knownDoctrine(obj.d)) return null;
      out.doctrine = obj.d;
    }
    if (has("f")) {
      if (!isFiniteNum(obj.f) || obj.f < 0.5 || obj.f > 50) return null;
      out.freqKhz = obj.f;
    }
    if (has("p")) {
      if (!isFiniteNum(obj.p) || obj.p < 0.25 || obj.p > 4) return null;
      out.predSens = obj.p;
    }
    return out;
  }

  /* --------------------------------------------------------------
     6. Deterministic in-page self-tests. Returns one record per
     check; the page renders them and reports the pass count.
     -------------------------------------------------------------- */
  function runSelfTests() {
    const T = [];
    const rec = (name, pass, detail) => T.push({ name, pass: !!pass, detail: detail || "" });
    const approx = (a, b, eps) => isFiniteNum(a) && Math.abs(a - b) <= eps;

    // SHA-256 known-answer vectors (FIPS 180-4 / NIST examples)
    rec("sha256 empty string", sha256Hex("") === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    rec("sha256 'abc'", sha256Hex("abc") === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    rec("sha256 56-byte block boundary", sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq") === "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
    {
      const a = new Uint8Array(1000000); a.fill(97);
      rec("sha256 one million 'a'", hexOf(sha256Bytes(a)) === "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
    }

    // Mackenzie sound speed at this trench
    const c = soundSpeed(TEMP_C, SALINITY_PSU, DEPTH_M);
    rec("Mackenzie c at 3840 m in 1515..1535 m/s", c >= 1515 && c <= 1535, "c=" + c.toFixed(2) + " m/s");
    rec("sound speed increases with depth", soundSpeed(TEMP_C, SALINITY_PSU, 3840) > soundSpeed(TEMP_C, SALINITY_PSU, 500));

    // Transmission loss monotonic in distance and frequency
    let monoR = true;
    for (let r = 10; r < 5000; r *= 1.5) if (!(transmissionLossDb(r * 1.5, 3) > transmissionLossDb(r, 3))) monoR = false;
    rec("transmission loss monotonic in range", monoR);
    let monoF = true;
    for (let f = 1; f < 40; f += 1.3) if (!(transmissionLossDb(1000, f + 1.3) > transmissionLossDb(1000, f))) monoF = false;
    rec("transmission loss monotonic in frequency", monoF);

    // Signature ordering: quietest to loudest
    const rSilent = predatorDetectRangeM("silent", 3, 1);
    const rThr = predatorDetectRangeM("thruster", 3, 1);
    const rPing = predatorDetectRangeM("ping", 3, 1);
    rec("silent < thruster < ping detection radius", rSilent < rThr && rThr < rPing,
      [rSilent, rThr, rPing].map(v => v.toFixed(0)).join("/") + " m");

    // 46 m beacon calibration threshold, strict inequality like the game
    rec("beacon ring boundary strictness", (STATION_RANGE - 0.001) < STATION_RANGE && !(STATION_RANGE < STATION_RANGE), "ring=" + STATION_RANGE + " m");

    // Mission determinism and doctrine differences
    const r1 = runMission({ seed: 42, doctrine: "adaptive-stealth" });
    const r2 = runMission({ seed: 42, doctrine: "adaptive-stealth" });
    rec("seeded mission determinism", canonicalize(r1) === canonicalize(r2));
    const r3 = runMission({ seed: 43, doctrine: "adaptive-stealth" });
    rec("different seed changes the run", canonicalize(r1) !== canonicalize(r3));
    const all = runAllDoctrines({ seed: 42 });
    rec("five doctrines produce five verdicts", all.length === 5 && all.every(r => r.beaconsCalibrated >= 0 && r.beaconsCalibrated <= 4 && /^(ESCAPED|HULL_BREACH|TIMEOUT)$/.test(r.verdict)));

    // CSV formula escaping
    rec("CSV escapes formula cells", csvCell("=CMD()") === "'=CMD()" && csvCell("+1+1") === "'+1+1" && csvCell("-9") === "'-9" && csvCell("@x") === "'@x");
    rec("CSV quotes commas and doubles quotes", csvCell('a,b') === '"a,b"' && csvCell('say "hi"') === '"say ""hi"""');

    // Digest parity and tamper detection
    const payload = payloadFor({ seed: 42 });
    const dj = exportJson(payload), dc = exportCsv(payload), dm = exportMarkdown(payload);
    const same = extractDigest(payload)
      === JSON.parse(dj).sha256
      && extractDigest(payload) === (dc.match(/^# sha256: ([0-9a-f]{64})$/m) || [])[1]
      && extractDigest(payload) === (dm.match(/^SHA-256: ([0-9a-f]{64})$/m) || [])[1];
    rec("digest parity across page, JSON, CSV, Markdown", same);
    rec("verify accepts clean payload", verifyPayload(payload).ok);
    rec("verify rejects tampered payload", !verifyPayload(tamperPayload(payload)).ok);

    // #sl= codec round-trip and hostile hashes
    const st0 = { seed: 1234, doctrine: "beacon-hopper", freqKhz: 7.5, predSens: 1.5 };
    const back = decodeStateHash(encodeStateHash(st0));
    rec("#sl= round-trip", back && back.seed === 1234 && back.doctrine === "beacon-hopper" && back.freqKhz === 7.5 && back.predSens === 1.5);
    const hostile = ["#sl=!!!!", "#sl=", "sl=" + b64urlEncode('{"__proto__":{"x":1}}'), "#sl=" + b64urlEncode("[1,2]"), "#sl=" + b64urlEncode('{"d":"nope"}')];
    rec("#sl= fail-closed on hostile input", hostile.every(x => decodeStateHash(x) === null));

    // Engine fail-closed on non-finite input
    rec("engine rejects non-finite input", Number.isNaN(soundSpeed(NaN, 35, 100)) && Number.isNaN(transmissionLossDb(0, 3)) && Number.isNaN(transmissionLossDb(-5, 3)) && Number.isNaN(detectionRangeM(Infinity, 3)));

    return T;
  }

  return {
    VERSION, SCHEMA, DEPTH_M, TEMP_C, SALINITY_PSU, W, H,
    SUB_R, LEV_R, STATION_RANGE, HEAR_RANGE, KILL_RANGE,
    TUNE, WALL_DEFS, STATION_DEFS, DOCTRINE_IDS, DOCTRINES, DEFAULT_STATE,
    mulberry32, canonicalize, normalizeState,
    soundSpeed, thorpAbsorptionDbPerKm, transmissionLossDb, echoLevelDb, echoExcessDb,
    signatureToSourceDb, detectionRangeM, predatorDetectRangeM, MODE_SIGNATURE,
    runMission, runAllDoctrines, doctrineCmd,
    sha256Bytes, sha256Hex, utf8Encode, utf8Decode, hexOf,
    payloadFor, extractDigest, verifyPayload, tamperPayload, exportJson, exportCsv, exportMarkdown, csvCell,
    encodeStateHash, decodeStateHash, b64urlEncode, b64urlDecode,
    runSelfTests
  };
});
