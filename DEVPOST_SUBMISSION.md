# Signal Lost - Trench Relay 09

## Elevator pitch

Signal Lost is a blind deep-ocean survival console where every sonar ping reveals the trench and exposes your position to the predator listening inside it. Beneath the game, a deterministic acoustic lab compares five pilot doctrines and seals the results with a SHA-256 integrity digest.

## Links

- Live demo: https://aariv.xyz/signal-lost-station/
- Repository: https://github.com/draarivpatel-ui/signal-lost-station

## 60-second judge demo script

1. **0-8 seconds:** Open the live demo and choose **Begin dive**. Press `Space` or **Ping** once; the black scope blooms into a fading phosphor point cloud while the hydrophone bearing and spectrogram react.
2. **8-18 seconds:** Steer with `WASD` or the arrow keys. Toggle **Silent running** (`F`) and watch the Systems readout change from `Running` to `Silent`; then fire one **Decoy** (`G`). The key idea is immediate: sound reveals the map, but sound also gives you away.
3. **18-28 seconds:** Point to **Abyssal stations** and the mission text. The objective is to calibrate four stations at 3,840 meters while managing battery, speed, noise and the contact bearing.
4. **28-40 seconds:** Scroll to **Acoustic sonar and stealth lab**. Keep the visible defaults - Seed `9`, Sonar kHz `3`, Contact sensitivity `1` - and choose **Run missions**. The table compares Aggressive Ping, Periodic Scout, Silent Creeper, Beacon Hopper and Adaptive Stealth by beacons, verdict, pings, peak dB, closest predator approach, battery floor and time.
5. **40-50 seconds:** Select a doctrine row or a bar in **Signature vs battery** to change the mission brief. Use **Copy #sl= link** to show that seed, doctrine, frequency and sensitivity travel in the URL hash.
6. **50-60 seconds:** Choose **Verify integrity**, then **Tamper demo**. The status line shows the recomputed digest rejecting the mutated brief. Finish with **Run self-tests**, which executes the deterministic in-page checks for acoustics, exports, codecs and tamper detection.

## Inspiration

Submarine fiction often treats sonar as a magic radar screen. The compelling design constraint is the real tradeoff: active sensing creates information for both the pilot and the threat. We wanted that tension in a small browser game, then wanted the underlying acoustic model exposed well enough for a judge to audit rather than take on faith.

## What it does

- Runs a complete blind bathysphere game in HTML5 Canvas with procedural sonar echoes, a hydrophone compass, a scrolling spectrogram, battery and signature meters, silent running, decoys and four abyssal stations to calibrate.
- Models the predator acoustically: active pings, full-throttle motion and silent running change detection pressure instead of flipping a simple chase switch.
- Includes a deterministic mission comparator for five doctrines: Aggressive Ping, Periodic Scout, Silent Creeper, Beacon Hopper and Adaptive Stealth.
- Reports concrete mission outputs: beacons calibrated, verdict, pings emitted, peak signature in decibels, closest predator approach, battery floor and duration.
- Exports JSON, CSV and Markdown telemetry briefs stamped with one canonical SHA-256 digest, with spreadsheet formula escaping in CSV output.
- Encodes seed, doctrine, sonar frequency and predator sensitivity in a fail-closed `#sl=` URL bookmark.
- Runs 21 deterministic in-page checks covering SHA-256 vectors, acoustic monotonicity, seeded determinism, codec round trips and tamper detection.

## How we built it

The game is a dependency-free static page using vanilla JavaScript and Canvas. The reusable `sonar-lab.js` UMD module implements the acoustic and mission model outside the rendering layer: Mackenzie sound speed at the stated depth, temperature and salinity; spherical spreading plus Thorp absorption; seeded mulberry32 randomness; doctrine state machines; canonical JSON serialization; and a pure JavaScript FIPS 180-4 SHA-256 implementation. The browser interface wires the same module to tables, SVG charts, downloads, verification and URL-hash restoration.

## Challenges

- Making a mostly invisible game readable without weakening the fantasy, solved through fading point clouds, bearing instruments, spectrogram history and explicit speed or calibration feedback.
- Balancing the stealth loop so pinging is necessary but never free, with silent running slow enough to create tension rather than a dominant strategy.
- Keeping seeded missions reproducible while still producing distinct doctrine outcomes and readable exports.
- Treating the digest honestly: it detects post-export edits, but it is not a signature and does not prove authorship.
- Preserving keyboard access, reduced-motion behavior and a no-dependency static deployment while adding a dense instrument panel.

## Accomplishments

- The game and the analysis lab share one auditable acoustic model instead of telling different stories.
- The lab is not a screenshot or a mockup: every table row comes from a seeded mission run, every export can be reverified, and tampering is demonstrated in page.
- The repository carries 530 Node tests plus a zero-dependency headless-Chromium audit covering DOM behavior, game behavior, hostile input, codecs, exports and browser layout checks.
- The entire experience is static and offline friendly, including local fonts and generated audio.

## What we learned

Small simulations become much more credible when their inputs, seeds, equations and failure modes are visible. We also learned that deterministic exports change the design conversation: instead of arguing about whether one stealth strategy feels better, the lab can compare exact seeded outcomes and preserve the evidence.

## What's next

- Add a replay timeline that visualizes predator position, ping origins and station calibration order for any exported mission.
- Add more trench layouts and mission seeds curated as challenge modes.
- Expand the lab with parameterized what-if sweeps across frequency, sensitivity and battery policy.
- Continue screen-reader and low-vision polishing for the dense instrument panels.

## AI assistance disclosure

AI-assisted coding tools helped draft and refactor portions of the implementation and documentation. Aariv Patel directed the work, reviewed and edited the output, and takes responsibility for the final submission. Verification claims are anchored in the checked-in Node and browser audit suites.

## Local verification

```sh
npm test
```

The checked-in `npm test` script runs `node --test`. The optional browser audit command is `node tools/browser-audit.js`.
