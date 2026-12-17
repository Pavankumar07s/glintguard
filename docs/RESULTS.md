# GlintGuard — measured results

Device: Samsung Galaxy A52s 5G (Snapdragon 778G), indoor room at night, phone torch.
Lenses: real camera lenses (laptop webcam, smartphone rear cameras). Decoys: laptop keyboard keycaps,
charger, screen, whiteboard, fabric, skin. Labels: tapped in the app; a flag counts as a hit within 40 px.
Baseline: "brightness-only" = the 10 brightest small spots in one torch-on frame (what a plain torch check shows).

## Held-out test (pipeline frozen before these scans were taken) — 2026-12-18

| Method | Lenses found | False alarms / scan |
|---|---|---|
| Brightness-only baseline | 3 / 5 (60%) | 9.5 |
| **GlintGuard** | **5 / 5 (100%)** | **2.0 (−79%)** |

4 scans, 5 lenses. Per scan false alarms: 0, 1, 6, 1. Most remaining false alarms come from one scan
(whiteboard edge, a spot on an active laptop screen, a skin highlight). Keyboard keycaps, the worst decoy
before tuning, were correctly held at "uncertain".

## Development set (rules were tuned on these 6 scans — in-sample, optimistic)

| Method | Lenses found | False alarms / scan |
|---|---|---|
| Baseline | 3 / 5 | 9.2 |
| GlintGuard (Python reference) | 5 / 5 | 1.0 |
| GlintGuard (on-device Kotlin) | 4 / 5 | 0.83 |

## Speed / privacy

- On-device analysis of a scan (2–5 views): **0.14–0.66 s** on the A52s (target < 1 s).
- Synthetic parity Python ↔ Kotlin: 8/8 identical; real scans agree except borderline spots (RANSAC randomness).
- No network use in the pipeline; frames are held in RAM (at most 2 scans) unless the developer export switch is on.

## Limits (be honest in the pitch)

- Small sample: 10 scans, 10 lens instances, one room, two lens types. Not yet a validated detector.
- No decoy-only held-out scans yet; no daylight scans yet.
- A lens facing away, or behind a two-way mirror / dark IR window, may not reflect: empty result = "nothing flagged on this object", never "safe".
