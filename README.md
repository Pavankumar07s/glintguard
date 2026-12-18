# GlintGuard

**A phone-first, on-device scanner that helps you spot hidden camera lenses.**
Team redString · iQOO Builders Cup 2026 · Smart Living track

Point the phone at one object, take a few small steps to the side, and GlintGuard pulses the torch
on and off while it watches every glint. A camera lens reflects light straight back (the "cat's-eye"
effect), so its glint appears only with the torch, stays pinned to the same spot on the object, and
is small, isolated and strong. Screws, glossy plastic, glass and LEDs behave differently and are
ignored. Everything runs on the phone: no upload, no account. GlintGuard ranks spots worth
checking; it never says a room is safe.

## How it works

| Stage | What happens | Where |
|---|---|---|
| Capture | Camera2: torch-on metering, exposure/WB/focus locked (flicker-safe 10 ms), repeating burst `[torch ON x4, OFF x4]`, frames near each switch dropped (rolling shutter), gyro-gated views | `modules/glint/android/.../GlintCamera.kt` |
| Per view | lit vs unlit: residual against a smooth diffuse-gain model (texture cancels), dilation-tolerant to hand shake, top-hat, blobs | `GlintPipeline.kt`, `tools/pipeline.py` |
| Across views | ORB + RANSAC homography on CLAHE'd lit frames → tracks on the object | same |
| Decision | torch gain · drift · persistence · shape · isolation · strength → score → *Look closer / Uncertain / Probably ordinary*, with reasons | same |
| UI | React Native (Expo Router): guided sweep with haptics + voice, ranked result, torch on/off close-up, guide | `src/app/` |

The Python pipeline in `tools/` is the reference used for tuning; the Kotlin port runs on the phone
and is checked against it (`/parity` dev screen). On a Samsung A52s a 5-view scan is analysed in
~0.3–0.5 s.

## On-device AI (in progress)

GlintGuard can explain each result in plain language with a small language model that runs on the phone:
Liquid AI's LFM2.5 (350M int8 "Fast", 404 MB; 1.2B int4 "Detailed", 737 MB) through Google's LiteRT-LM runtime,
CPU by default with an experimental GPU option. **The AI explains; the measured pipeline decides.** It only rewrites
facts that code built from the measurements, never sees the score, and never changes a band, a count or the next
step. A deterministic template is shown at once and stays whenever the model is missing, slow or fails the validator.

- Get it: Settings → On-device AI → Download. The model is downloaded once from Hugging Face (sha256-checked) and
  then works offline. That download is the only internet request; scans and results never leave the phone.
- Steps are logged under the logcat tag `GlintAI` (`adb logcat -s GlintAI:I`).
- Details, model card and privacy: `docs/AI.md`. Device tests: `docs/TEST_PLAN.md` (T1–T16).
  Performance numbers: TBD after device test.

## Run it

Requirements: Node 22+, JDK 17, Android SDK/NDK, an Android phone with USB debugging.

```bash
npm install
npx expo run:android          # builds the dev client with the native module and installs it
npx expo start --dev-client   # Metro
npx tsc --noEmit && npm test  # typecheck + explanation unit tests (Node 24 runs the .ts directly)
```

Release APK for the phone (arm64-v8a only; the phones we target are arm64 and this keeps the AI runtime out of other ABIs):

```bash
cd android && ./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a
adb install -r app/build/outputs/apk/release/app-release.apk   # -r keeps a downloaded model
```

## Tools (laptop)

```bash
python3 -I tools/test_pipeline.py      # synthetic self-test (lens vs screw/gloss/LED decoys)
./tools/pull_scans.sh                  # copy debug scans (+ in-app labels) from the phone
python3 -I tools/eval.py --debug       # GlintGuard vs brightness-only baseline on labelled scans
python3 -I tools/export_synth.py       # synthetic scans for on-device parity tests
```

Raw scans (`data/`) are never committed: they are photos of real rooms.

## Docs

- `docs/RESEARCH.md`: hackathon rules, scoring, fact-check, prior art (LAPD, SweepLED), risks
- `docs/PLAN.md`: build plan and status log
- `docs/RESULTS.md`: measured results; `docs/TEST_PLAN.md`: remaining tests
- `docs/AI.md`: on-device AI explanations (architecture, model card, privacy)
- `docs/PITCH.md`: Round 2 pitch material
- `docs/GlintGuard_iQOO_Hack.pdf`: idea-round deck
