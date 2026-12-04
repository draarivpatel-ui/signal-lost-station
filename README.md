# Signal Lost - Trench Relay 09

A deep-ocean acoustic sonar survival horror game built with HTML5 Canvas. Pilot a blind bathysphere at 3,840 meters depth where nothing is visible until illuminated by active sonar pings, while every ping reveals your coordinates to an acoustic trench predator.

- **Live demo:** [Play Signal Lost - Trench Relay 09](https://aariv.xyz/signal-lost-station/)
- **Devpost brief:** [DEVPOST_SUBMISSION.md](DEVPOST_SUBMISSION.md)

## First screen

You are blind at 3,840 m. A ping lights the trench, and the same ping tells the contact where you are. The standby briefing gives the three moves in order, the Standby, Dive, Surface track shows where the run sits, and the strip above the scope quotes figures computed live by the acoustic model that drives the scope, the hydrophone compass and the lab.

![Standby briefing on the sonar scope, with the three-step dive order, the Standby, Dive, Surface track, the hydrophone compass and live figures from the acoustic model](docs/standby-1440x900.png)

![Mid-dive with a sonar ping ring, a deployed decoy, located stations and the hydrophone compass](docs/dive-1440x900.png)

![The acoustic sonar and stealth lab with the five-doctrine mission comparator and its charts](docs/sonar-lab-1440x900.png)

![Signal Lost Gameplay](signal_lost_sonar.png)

## Gameplay & Mechanics

- **Blind Echo-Location Navigation** Cavern walls and deep-trench transponders remain pitch-black until struck by an expanding sonar wave (`SPACE` or Left Click), leaving phosphor point-cloud echoes that slowly fade.
- **Acoustic Threat AI** Emitting active sonar or running thrusters at full power raises your acoustic signature, drawing an unseen trench contact toward the origin of your last ping.
- **Silent Running (`F`)** Cut main thrusters and suppress acoustic emissions to let the predator pass in the dark while regenerating battery reserves.
- **Transponder Calibration** Hold position within 46 meters of all four abyssal relay beacons, under 32 meters per second, to restore surface telemetry and escape the trench.

## Acoustic Sonar & Stealth Lab

Below the game canvas lives a deterministic workbench (`sonar-lab.js`, a dependency-free UMD module) that exposes the same acoustic model the game runs on:

- **Sonar-equation engine** Mackenzie sound speed at 3,840 m, 2 C and 34.7 PSU; spherical spreading plus Thorp absorption; passive predator detection radii for silent running, full thrusters and active pings.
- **5-doctrine seeded mission comparator** aggressive-ping, periodic-scout, silent-creeper, beacon-hopper and adaptive-stealth run identical seeded 4-beacon missions and report beacons calibrated, verdict, pings, peak signature, closest predator approach and battery floor.
- **SHA-256 audited telemetry exports** JSON, formula-injection-safe CSV and Markdown briefs all carry one canonical digest, shared verbatim with the on-page fingerprint, plus verify and tamper-demo controls.
- **`#sl=` share links** seed, doctrine, sonar frequency and predator sensitivity encode into a fail-closed base64url bookmark that restores the whole bench on reload.
- **In-page self-tests** 21 deterministic checks run live in the browser (SHA-256 known-answer vectors, acoustic monotonicity, seeded determinism, codec round-trips, tamper detection).

## Quick Start

Open `index.html` directly in a modern browser. No build step or dependency installation is required; the game, fonts and lab assets are local.

## Verification

- `npm test` runs 533 Node tests (0 dependencies, `node --test`): acoustic equations, mission determinism, SHA-256 vectors, exporters, the `#sl=` codec, hostile-input handling, DOM smoke tests, game behavior, the standby briefing and proof strip wiring, and the social preview image.
- `node tools/browser-audit.js` runs a zero-dependency headless-Chromium audit (47 checks) over CDP at 1440x900 and 390x844: real pointer clicks, hash reload restoration, console/network/overflow checks, the live proof strip figures and the graceful lab fallback.
- `node tools/capture-screenshots.js` regenerates the screenshots above from the running game and writes `docs/og-preview.png`, the 1200x630 image used by the `og:image` and `twitter:image` tags. It also reports horizontal overflow and briefing clipping on a 390 pixel phone.

## Play Online

Live playable build: `https://aariv.xyz/signal-lost-station/`
