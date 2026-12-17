# GlintGuard — measured results

Device: Samsung Galaxy A52s 5G (Snapdragon 778G), indoor room at night, phone torch.
Lenses: real camera lenses (laptop webcam, smartphone rear cameras). Decoys: laptop keyboard keycaps,
charger, screen, whiteboard, fabric, skin. Labels: tapped in the app; a flag counts as a hit within 40 px.
Baseline: "brightness-only" = the 10 brightest small spots in one torch-on frame (what a plain torch check shows).

## Held-out test (pipeline frozen before these scans were taken) — 2026-12-18

| Method | Lenses found | False alarms / scan |
|---|---|---|
| Brightness-only baseline | 3 / 5 (60%) | 9.5 |
| **GlintGuard on the phone (A52s, Kotlin) — quote this** | **4 / 5 (80%)** | **2.5 (−74%)** |
| GlintGuard reference (Python, same rules) | 5 / 5 (100%) | 2.0 (−79%) |

The phone and the Python reference use identical rules; they differ on borderline spots because OpenCV's
feature matching / RANSAC gives slightly different view alignments on the two builds.

4 scans, 5 lenses. Per scan false alarms: 0, 1, 6, 1. Most remaining false alarms come from one scan
(whiteboard edge, a spot on an active laptop screen, a skin highlight). Keyboard keycaps, the worst decoy
before tuning, were correctly held at "uncertain".

## Development set (rules were tuned on these 6 scans — in-sample, optimistic)

| Method | Lenses found | False alarms / scan |
|---|---|---|
| Baseline | 3 / 5 | 9.2 |
| GlintGuard (Python reference) | 5 / 5 | 1.0 |
| GlintGuard (on-device Kotlin) | 4 / 5 | 0.83 |

## Changes after the held-out test (verified on the dev set only, held-out re-checked once)

- Crowding is now counted after merging duplicate detections of the same glint (a lens's own duplicates were
  counted as "neighbours"); held-out result unchanged in Python (5/5, 2.0), phone 4/5, 2.5.
- New: a second torch-on frame per view is captured; spots that change between the two torch-on frames are dropped
  as "screen / flickering light". Verified on synthetic decoys only (older scans don't have the second frame).

## Speed / privacy

- On-device analysis of a scan (2–5 views): **0.14–0.66 s** on the A52s (target < 1 s).
- Synthetic parity Python ↔ Kotlin: 8/8 identical; real scans agree except borderline spots (RANSAC randomness).
- No network use in the pipeline; frames are held in RAM (at most 2 scans) unless the developer export switch is on.

## Limits (be honest in the pitch)

- Small sample: 10 scans, 10 lens instances, one room, two lens types. Not yet a validated detector.
- No decoy-only held-out scans yet; no daylight scans yet.
- A lens facing away, or behind a two-way mirror / dark IR window, may not reflect: empty result = "nothing flagged on this object", never "safe".

## Crop classifier experiment (MobileNetV3-Small, 2026-12-18) — not shipped

- Data: 1,828 crops (3×64×64: torch-on, torch-off, difference) from the 10 labelled scans; only **21 lens crops**
  (9–10 lens instances, all visible phone/laptop camera modules, no pinholes).
- Leave-one-scan-out: crop-level AUC **0.80**.
- Used as a gate on the pipeline's "look closer" flags: p ≥ 0.1 removes 13 of 15 false alarms **but also 5 of 6 real
  lenses**. Too little (and too narrow) lens data, so the app keeps the physics-only decision.
- To revisit before the final: ≥100 lens crops incl. small/pinhole lenses (lens behind a 2–3 mm hole), plus CC0
  retroreflection crops from the "Watching the Watchers" dataset; then use p_lens as one score term, not a hard gate.
