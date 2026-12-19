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

## Next steps (in order, 2026-12-19)
1. **Phone tests for the two new features:** docs/TEST_PLAN.md, "Next on the phone". First the Two-light go/no-go
   (Gate A), then the Lights-off test with a TV remote. Tune the thresholds from the `GLINT_2L` / `GLINT_DARK` logs.
2. Earlier pending: the Find it lock test and the IR ring test (`GLINT_LOCK|GLINT_FIND|GLINT_IR`), backpack false alarms.
3. **Round 2 submission (Dec 20):** demo video (script in docs/PITCH.md), deck update, push the repo (needs the user's
   own `gh auth login`).

**Laptop RAM is tight (11 GB, crashes under load):** run one agent at a time, and build with
`--no-daemon --max-workers=2 -Dorg.gradle.parallel=false -Pkotlin.compiler.execution.strategy=in-process`.

## Working style the user wants
- Work autonomously: fix things and move to the next phase without asking.
- Never tap the phone while the user is using it.
- Explain results in plain words.
