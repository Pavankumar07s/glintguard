# GlintGuard handoff (2026-12-18, evening)

Read this first, then docs/PLAN.md ("Status log", newest entry last).

## Project
- **What:** GlintGuard, a hidden-camera finder for the iQOO Builders Cup 2026 (Smart Living). Team redString, Pavan builds solo.
- **Deadlines:**
  - Round 2 due **2026-12-20**: working APK, repo, demo video, deck.
  - Top 15 announced Dec 22.
  - Final Dec 26–27 in Bengaluru, on a loaned iQOO 16.
- **Stack:**
  - Expo SDK 58 / React Native 0.88 (Expo Router, `src/app`).
  - Local Kotlin Expo module `modules/glint`: Camera2, OpenCV 4.13, LiteRT-LM 0.21, Kotlin 2.3.21.
- **Repo:** `/home/pavan/Desktop/IQUU/glintguard`, branch master, author pavankumar07s. Commits end with a Co-Authored-By line. All work is committed; the latest commit is `HEAD`.
- **Test phone:** Samsung A52s, adb serial RZCR905C88K, package `com.redstring.glintguard`.

## Build / install
- **Release build:** run in the background; long foreground waits kill the session.
  `cd android && JAVA_TOOL_OPTIONS="-Djava.net.preferIPv4Stack=true" ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a`
- **Install:** `cp android/app/build/outputs/apk/release/app-release.apk dist/GlintGuard-round2.apk && adb install -r dist/GlintGuard-round2.apk`
- **Prebuild:** after app.json icon or splash changes, run `npx expo prebuild --platform android --no-install`. It recreates `android/`, so the next build is a full one (2–3 min).
- **Checks:** `npx tsc --noEmit`; `npm test` (44 node tests for `src/lib/explain`); `python3 -I tools/test_pipeline.py`; `python3 -I tools/eval.py`.
- **Disk:** the laptop has only ~1.6 GB free. Never download model files to the laptop.
- **Screenshots:** a scratchpad helper takes a screenshot as `adb exec-out screencap -p`, downscaled with PIL.

## Features (all working on the A52s)
1. **Object scan:** torch on/off glint pipeline; eval 10/10 lenses, 1.5 false alarms per scan.
2. **Room scan:** 360° sweep, then the room map.
   - **Find it:** gyro heading shared through `OrientationHub`. When within 25°, a visual lock (`TargetLock.kt`) matches the spot's saved crop in the live preview and shows a blue "LOCKED ON" ring.
3. **Infrared:** live IR-LED rings (`IrDetector.kt`) with hold/fade, hysteresis, smoothing and stable numbers.
4. **Wi-Fi:** camera scan (ONVIF / SSDP / RTSP / HTTP).
5. **On-device AI explanations:** LFM2.5-350M on CPU, downloaded in the app. See docs/AI.md.
   - The model only rewrites measured facts.
   - The validator in `src/lib/explain/core.ts` checks grounding, overclaims, example leaks and length, with a template fallback.
   - The A52s GPU outputs `<|pad|>` garbage, so the engine falls back to CPU automatically.
6. **Design:** the user's own design system, specs in `docs/design/*.dc.html`.
   - Split-circle icon to the logo spec, splash slide animation, intro storyboard motion, welcome orbit.
   - The user **rejected** a glossy "AI-looking" redesign: only refine his design, never replace it.

## Tuning logs (logcat)
- `GLINT_LOCK` (~1/s: score s, margin m, scale sc, sep, ms)
- `GLINT_FIND` (lock gained or lost)
- `GLINT_IR` (new IR ring: mean, strength, tint, misses)
- `GlintAI step=...`
- `GLINT_AI_REJECTED` (rejected model text)

## Next steps (in order)
1. **Phone test.** Instructions were already given to the user and nothing has run yet.
   - Run `adb logcat -c`, then have the user do:
     - Room scan → Find it: turn to the spot, hold 3–4 s, watch for the blue LOCKED ON ring.
     - Infrared with a TV remote held on, panning slowly.
   - Read the results with `adb logcat -d | grep -E "GLINT_LOCK|GLINT_FIND|GLINT_IR"`.
   - Tune `LOCK_SCORE` (0.55) and `LOCK_MARGIN` (0.05) in `src/app/find.tsx`, and the thresholds in `IrDetector.kt`.
2. **Optional:** a "Show intro again" row in Settings, which resets `onboarded`.
3. **Backpack false alarms:** the user turns on "Save scans on this phone", object-scans the backpack and labels it.
   - Pull with `tools/pull_scans.sh`, then tune for embossed leather without losing lenses (run eval.py).
4. **Dark Trigger**, from docs/INNOVATION.md idea #1: lights off → IR LEDs turn on and the IR-cut filter clicks; torch on → IR turns off. Build it on `IrDetector` plus the light sensor and the mic.
5. **Round 2 submission (Dec 20):**
   - 60–90 s demo video script (in docs/PITCH.md).
   - README.
   - Deck update with business slides and the INNOVATION.md positioning.
   - Push the repo: it needs the user's own `gh auth login`, because gh is logged in as a different account.

## Working style the user wants
- Work autonomously: fix things and move to the next phase without asking.
- Never tap the phone while the user is using it.
- Explain results in plain words.
