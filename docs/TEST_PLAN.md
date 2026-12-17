# GlintGuard — remaining tests

Status 2026-12-18: 10 labelled scans done (dev 6 + held-out 4, all with lenses). Phone held-out result:
4/5 lenses, 2.5 false alarms/scan vs plain torch 3/5, 9.5.

## Before the Round 2 submission (Dec 20): must do

| # | Test | Scans | Why | Status |
|---|---|---|---|---|
| 1 | **Release APK smoke test**: install, scan, result, close-up, guide, with no laptop / Metro | 2–3 | Judges and the demo video use this build | ☐ |
| 2 | **Decoy-only scans** (no lens): screws, glasses, mirror, TV remote, glossy bottle, charger, keyboard, phone screen on | 10 | False-alarm rate on lens-free objects; first real test of the screen/flicker rule | ☐ |
| 3 | **Lights-on scans** (normal room light), with and without a lens | 6 (3 lens + 3 decoy) | All tests so far were at night; daylight changes the torch contrast | ☐ |
| 4 | **Demo rehearsal**: the 60–90 s script in docs/PITCH.md, 3 takes | 3 | Video = 10 points; also catches UX problems | ☐ |

About 20 scans in total; at 1–2 minutes each, roughly 45 minutes including labelling.

## Nice to have before Dec 20

| # | Test | Scans | Why |
|---|---|---|---|
| 5 | Hidden pinhole-like lens: phone camera behind a 2–3 mm hole in a box or clock, 2 distances | 6 | The real use case (all lenses so far were visible modules) |
| 6 | Second room / different objects | 5 | Shows it is not tuned to one room |

## Before the Final (Dec 26–27, iQOO 16)

| # | Test | Why |
|---|---|---|
| 7 | Run the camera probe + torch sync test on the iQOO 16 at check-in | Different camera HAL: exposure lock, torch timing, 3× periscope access |
| 8 | Re-run 5–10 scans on the iQOO 16 | Thresholds were tuned on the A52s |
| 9 | 30+ more lens scans (mostly pinhole-style) | Needed before the crop classifier can help (see RESULTS.md) |
| 10 | Battery / temperature during 10 back-to-back scans | HackTracker scores performance and integrity (10 points) |

## How to run a test scan
1. Home → Start object scan → type a name (e.g. "decoy: glasses") → tap the shutter.
2. Hold still for 1 s, then step right slowly; pause at each buzz until the 5 dots fill.
3. On the Result screen: Developer label → tap the real lens (or none) → Save.
4. On the laptop: `./tools/pull_scans.sh && python3 -I tools/eval.py --debug`.
