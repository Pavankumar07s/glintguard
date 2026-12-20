<p align="center"><a href="https://pavankumar07s.github.io/glintguard/"><img src="docs/banner/banner.png" alt="GlintGuard: find hidden camera lenses with just your phone. 4 of 5 lenses found, 74% fewer false alarms than a plain torch, analysis under 0.8 s, 0 bytes uploaded." width="100%"></a></p>

<p align="center">
  <a href="https://pavankumar07s.github.io/glintguard/"><b>Website</b></a> ·
  <a href="https://github.com/Pavankumar07s/glintguard/releases/latest"><b>Download the APK</b></a> ·
  <a href="#the-app">See the app</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#run-it-yourself">Run it yourself</a> ·
  <a href="docs/RESULTS.md">Measured results</a> ·
  <a href="docs/HANDOFF.md">Handoff / status</a>
</p>

# GlintGuard: find hidden camera lenses with just your phone

**In one sentence:** point your phone at an object and take a few small steps. GlintGuard pulses the torch, watches
every glint and flags the one that behaves like a camera lens, all on the phone, with nothing uploaded.

Team redString · iQOO Builders Cup 2026 · Smart Living track

## Try it

**Download:** [`GlintGuard-round2.apk`](https://github.com/Pavankumar07s/glintguard/releases/latest) from the
latest release. It needs an Android 10+ phone with an arm64 processor (almost every phone since 2019).

1. Open the APK on the phone and allow "Install unknown apps" for your browser or file manager when asked.
2. Open GlintGuard, allow the camera, and try **Object scan** on a phone's rear camera in a dim room.
3. Optional: go to Settings → On-device AI → Download. It's a one-time 404 MB download over Wi-Fi.

## The website

**Live:** <https://pavankumar07s.github.io/glintguard/>: one page, no login. It's built in the app's own design system.

| | |
|---|---|
| [![Website hero: move the torch over a dark bedroom to find the hidden lens](docs/screenshots/website_hero.png)](https://pavankumar07s.github.io/glintguard/) **Torch demo.** Your cursor is a torch; when it reaches the clock, the hidden lens glints and gets flagged. | [![Website toolkit: eight checks as live mini-demos](docs/screenshots/website_toolkit.png)](https://pavankumar07s.github.io/glintguard/#features) **The toolkit.** All eight checks as live mini-demos. You can click the light switch. |

Also on the site:
- **"Lens or just shiny?":** step sideways and watch reflections slide while the lens glint stays pinned.
- **Results**, measured against a plain torch.
- **Lights-off and Two-light test animations.**
- **The on-device AI card**, a **screens carousel** and **one-tap APK download**.

Source: [`website/`](website/), a single static `index.html` deployed to GitHub Pages from the `gh-pages` branch.

## The app

Dark, quiet, one hand. Each check is a tab on the camera screen. Every result comes with plain-language next steps.

| | | |
|---|---|---|
| ![Welcome](docs/screenshots/01_welcome.png) **Welcome:** permission, and nothing leaves the phone | ![Intro](docs/screenshots/02_intro.png) **Intro:** how a scan works, in 20 seconds | ![Object scan](docs/screenshots/03_object_scan.png) **Object scan:** torch pulses while you step |
| ![Room scan](docs/screenshots/04_room_scan.png) **Room scan:** turn a full circle and get a 360° map | ![Infrared](docs/screenshots/05_infrared.png) **Infrared:** live rings on night-vision LEDs | ![Wi-Fi](docs/screenshots/06_wifi.png) **Wi-Fi:** cameras on the same network |
| ![Room report](docs/screenshots/07_room_report.png) **Room report:** what was checked and what to check next | ![Lights-off test](docs/screenshots/09_lights_off_test.png) **Lights-off test:** makes a night-vision camera react | ![Two-light test](docs/screenshots/10_two_light_test.png) **Two-light test:** lens or just shiny? |

More in [`docs/screenshots/`](docs/screenshots/), including the guide ("If a spot still looks suspicious") and settings.
Screens were captured on a Samsung Galaxy A52s; camera previews are dark because the phone was lying in a dark room.

## The problem

Hidden cameras turn up in hotel rooms, rentals, PG rooms and changing rooms. The phone apps that claim to find them
mostly don't work:

- **EFF, Dec 2026:** tested 20 hidden-camera apps and recommended none. "EMF" detection failed in all of them, and
  keyboard keys were flagged as lenses.
- **UCL, SOUPS 2026:** 34 people with 19 detectors still missed 58.8% of devices. Clear results and next steps
  mattered more than the sensor.

So GlintGuard has to tell a **real lens from a shiny surface**, say **what to do next**, and do it with **only a
phone**, without an account or an upload.

## What we built

| Feature | What it does | Status on the Samsung A52s |
|---|---|---|
| **Object scan** | Torch pulses on and off while you take small steps. A glint that appears only with the torch and stays pinned to the object is flagged; screws, glass, glossy plastic and LEDs are not | Working · [results](#how-good-is-it) |
| **Room scan + Find it** | Turn a full circle; every lens-like glint goes on a 360° map. *Find it* turns you back to a spot by gyro heading, then visually locks on ("LOCKED ON") | Working |
| **Infrared** | Live rings on the infrared LEDs of night-vision cameras, steady (no blinking) | Working |
| **Wi-Fi check** | Finds cameras on the same network (ONVIF, SSDP, RTSP, HTTP) | Working |
| **Room report** | One list of every spot to check, the places not yet checked, and what to do next | Working |
| **On-device AI** | A small LLM on the phone explains each result in plain words. It never decides what is flagged | Working (CPU): ~4 s to the first word, 7–11 s per explanation |
| **Lights-off test** *(new)* | Lights off: a night-vision camera turns its infrared on. Our light on: it turns it off. The app checks that the glow follows **our** light schedule, twice, with a steady delay | Built and unit-tested; device test pending |
| **Two-light test** *(new)* | The screen lights the object from beside the front camera, then from the bottom. A lens reflects only the light beside the camera; a shiny surface reflects both | Built and unit-tested; device go/no-go pending |

## How good is it?

We tested it on held-out scans: the pipeline was frozen **before** these scans were taken. The baseline is what a
plain torch check shows: the 10 brightest small spots in one torch-on frame.

| Method | Lenses found | False alarms per scan |
|---|---|---|
| Plain torch (10 brightest spots) | 3 / 5 | 9.5 |
| **GlintGuard on the phone (A52s)** | **4 / 5** | **2.5 (−74%)** |
| GlintGuard Python reference (same rules) | 5 / 5 | 2.0 (−79%) |

- Analysis takes **0.14–0.75 s** per scan on the phone. **0 bytes** are uploaded.
- The sample is small: 10 scans, one room at night, two lens types. Misses are reported, not hidden; see
  [`docs/RESULTS.md`](docs/RESULTS.md).
- GlintGuard never says a room is "safe". A lens facing away, or behind dark glass, may not reflect.

## How it works

<p align="center"><img src="docs/architecture/architecture.png" alt="GlintGuard architecture: React Native app over a Kotlin Expo module (Camera2 capture, OpenCV lens pipeline, room map and Find it, infrared and lights-off, two-light test, Wi-Fi check, on-device AI) on the phone; Python tuning tools on the laptop; one-time model download from Hugging Face." width="100%"></p>

**Object scan, step by step**

| Stage | What happens | Where |
|---|---|---|
| Capture | Camera2 with metering under the torch, exposure, white balance and focus locked (flicker-safe 10 ms), a repeating burst `[torch ON ×4, OFF ×4]`, frames near each switch dropped (rolling shutter), and views gated by the gyro | `GlintCamera.kt` |
| Per view | Lit against unlit: the residual from a smooth diffuse-gain model (texture cancels), tolerant of hand shake, then top-hat filtering and blobs | `GlintPipeline.kt`, `tools/pipeline.py` |
| Across views | ORB + RANSAC homography on CLAHE'd lit frames, giving tracks on the object | same |
| Decision | Torch gain · drift · persistence · shape · isolation · strength → a score → *Look closer / Uncertain / Probably ordinary*, with reasons | same |
| Explain | Code turns measurements into facts. The on-device LLM rewrites them in plain words, and a validator rejects anything ungrounded (template fallback) | `LlmEngine.kt`, `src/lib/explain/` |

**The two new tests, in plain words**

- **Lights-off test:**
  - Most hidden night-vision cameras switch on infrared LEDs when the room goes dark and off when bright light hits
    them. The phone sees those LEDs as purple dots.
  - With the phone resting, you switch the room lights off. The app flashes its own light on a timed schedule (torch
    with the rear camera, or a white screen with the front camera).
  - It reports "reacted" only if the infrared turns off after our light and back on after it, twice, with the same
    delay. A remote, charger LED or lamp doesn't follow the schedule. Spec: [`docs/DARK_TRIGGER.md`](docs/DARK_TRIGGER.md).
- **Two-light test:**
  - A lens is a retroreflector: it sends light back toward where it came from. The front camera watches the object
    while the screen shows a white band next to the camera, then a band at the bottom, then black.
  - Bright under the top band only means a lens. Bright under both means shiny. Bright even when black means
    something glowing. Spec: [`docs/TWO_LIGHT.md`](docs/TWO_LIGHT.md).

## What makes it different

1. **Lens or shiny, with no add-on.** The phone's own motion varies the viewing angle. SweepLED (MobiSys 2026) needs
   an LED case and LAPD needs a ToF sensor; GlintGuard does it with the torch and the gyro.
2. **A 360° room map with a way back to each spot.** *Find it* guides you back by heading, then locks onto the spot
   visually.
3. **It makes the camera give itself away.** The Lights-off test turns a night-vision camera's own light sensor
   against it.
4. **On-device AI that explains but never decides.** The model sees measured facts, never the score; a validator
   blocks overclaims such as "the room is safe". It runs offline on the phone (LiteRT-LM + LFM2.5-350M).
5. **Honest numbers.** Held-out results against a plain-torch baseline, with the misses listed.

## Run it yourself

Requirements: Node 22+ (24 recommended), JDK 17, the Android SDK and NDK, and an arm64 Android phone with USB
debugging on.

```bash
git clone https://github.com/Pavankumar07s/glintguard.git && cd glintguard
npm install
npx expo prebuild --platform android --no-install
cd android && JAVA_TOOL_OPTIONS="-Djava.net.preferIPv4Stack=true" ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
adb install -r app/build/outputs/apk/release/app-release.apk   # -r keeps a downloaded AI model
```

Then, in the app, go to Settings → On-device AI → Download. It's a one-time 404 MB download over Wi-Fi, sha256-checked
and then offline.

<details>
<summary>More: dev build, checks, laptop tools, low-RAM build</summary>

- **Dev build with live reload:** `npx expo run:android`, then `npx expo start --dev-client`.
- **Checks:** `npx tsc --noEmit && npm test` (107 tests) · `python3 -I tools/test_pipeline.py` ·
  `python3 -I tools/test_twolight.py`.
- **Tuning on real scans:** `./tools/pull_scans.sh && python3 -I tools/eval.py --debug`. It compares GlintGuard with
  the plain-torch baseline on labelled scans.
- **Two-light frames:** `python3 -I tools/twolight.py --folder data/twolight/<id>`.
- **Low-RAM laptop:** add `--no-daemon --max-workers=2 -Dorg.gradle.parallel=false -Pkotlin.compiler.execution.strategy=in-process`
  to the Gradle command.
- **Not in git:** raw scans (`data/`) are photos of real rooms and are never committed. `android/` is generated.

</details>

## What's in the repository

```
src/app/          screens (Expo Router): scan, result, spot, room, find, infrared, dark-trigger, twolight, wifi, report…
src/lib/          app state, AI prompts + validator (explain/), lights-off logic (darkTrigger/), two-light logic
src/ui/           design system: theme, logo, controls
modules/glint/    Kotlin Expo module: Camera2 capture, OpenCV lens pipeline, room map, IR, two-light, Wi-Fi, on-device AI
tools/            Python reference pipeline, evaluation, two-light analysis, tests
website/          project website (GitHub Pages): https://pavankumar07s.github.io/glintguard/
docs/             plan + status log, results, test plan, specs, pitch, design boards, banner, architecture, screenshots
```

## Learn more

| If you want to… | Read |
|---|---|
| Continue the work (status, next steps) | [`docs/HANDOFF.md`](docs/HANDOFF.md) |
| See the measured results and limits | [`docs/RESULTS.md`](docs/RESULTS.md) |
| Understand the on-device AI | [`docs/AI.md`](docs/AI.md) |
| Read the new-test specs | [`docs/DARK_TRIGGER.md`](docs/DARK_TRIGGER.md), [`docs/TWO_LIGHT.md`](docs/TWO_LIGHT.md) |
| See what is new against prior art | [`docs/INNOVATION.md`](docs/INNOVATION.md), [`docs/RESEARCH.md`](docs/RESEARCH.md) |
| Run the remaining phone tests | [`docs/TEST_PLAN.md`](docs/TEST_PLAN.md) |
| Read the pitch and demo script | [`docs/PITCH.md`](docs/PITCH.md), [`docs/GlintGuard_iQOO_Hack.pdf`](docs/GlintGuard_iQOO_Hack.pdf) |

## Licence

[MIT](LICENSE). The bundled Geist and IBM Plex Mono fonts keep their own licences (SIL OFL).
