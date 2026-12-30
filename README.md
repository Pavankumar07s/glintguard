<p align="center"><a href="https://pavankumar07s.github.io/glintguard/"><img src="docs/banner/banner.png" alt="GlintGuard: find hidden camera lenses with just your phone. Three screens of the app: turning in the practice room, a glint marked on a clock, and the list for checking by hand." width="100%"></a></p>

<p align="center">
  <a href="https://pavankumar07s.github.io/glintguard/"><b>Website</b></a> ·
  <a href="https://github.com/Pavankumar07s/glintguard/releases/latest"><b>Download</b></a> ·
  <a href="#the-app">The app</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#how-good-is-it">Results</a> ·
  <a href="#run-it-yourself">Run it yourself</a>
</p>

# GlintGuard

**Find hidden camera lenses with just your phone.** Turn the lights off, turn around slowly, and GlintGuard marks what
shines back like a lens. Scans stay on your phone, and you don't need an account.

Made by Team Xor7 for the iQOO Builders Cup 2026, Smart Living track.

## Try it

1. Download the APK from the [latest release](https://github.com/Pavankumar07s/glintguard/releases/latest). It needs
   Android 10 or newer and an arm64 processor, which most phones since 2019 have.
2. Open the file. If Android asks, allow your browser to install apps.
3. Make the room dim, open GlintGuard, allow the camera and scan another phone's rear camera as a test.

> [!NOTE]
> The pictures below show the **new version**, which we are testing for the Final. The download is still the earlier
> version: it looks different.

## The app

| | | |
|:---:|:---:|:---:|
| <img src="docs/screenshots/app/3-new-place.webp" width="240" alt="New place: hotel, house, shop or gym, other"> | <img src="docs/screenshots/app/1-turn.webp" width="240" alt="Scanning the practice room while turning"> | <img src="docs/screenshots/app/2-glint.webp" width="240" alt="A glint marked on the alarm clock in the practice room"> |
| **1. Choose the place**<br>A hotel, a house, a changing room | **2. Turn slowly**<br>The bar shows what you've covered | **3. See what shines back**<br>Each spot gets a mark |
| <img src="docs/screenshots/app/4-check-by-hand.webp" width="240" alt="Check by hand: smoke alarm, clock, chargers, air vent, pictures, shelf items"> | <img src="docs/screenshots/app/5-dark.webp" width="240" alt="Infrared: a quick test with a TV remote before looking for infrared"> | <img src="docs/screenshots/app/6-message.webp" width="240" alt="A message to show at reception: I've found a hidden camera in my room. Please call the police."> |
| **Check by hand**<br>The usual hiding places, one by one | **Look for infrared**<br>The light of night-vision cameras | **Get help**<br>A message to show, in several languages |

Screens from a Samsung Galaxy A52s. Pictures 2 and 3 show the app's built-in practice room, not a real scan.

## The website

**[pavankumar07s.github.io/glintguard](https://pavankumar07s.github.io/glintguard/)**

| | |
|:---:|:---:|
| <img src="docs/screenshots/website/1-light-on.webp" alt="Light on. It looks back. An alarm clock with a lens shining in it."><br>**Find the lens in the clock** | <img src="docs/screenshots/website/2-shine.webp" alt="Look for the shine that stays put: a lens, a screw and glass from five sides."><br>**See why a lens is different** |
| <img src="docs/screenshots/website/3-by-hand.webp" alt="By hand: smoke alarm, clock, charger, picture frame, air vent, tissue box."><br>**Try every check** | <img src="docs/screenshots/website/4-results.webp" alt="Does it work? We counted. 4 of 5 lenses found."><br>**Read the results, misses included** |

These pictures show the **new website**.

## How it works

1. **The torch goes on and off.** A lens sends light straight back, so it shines only while the torch is on.
2. **You move a little.** A lens keeps shining from the same point. Reflections on screws, glass and plastic slide or
   change.
3. **The app compares the pictures** and marks the spots that behave like a lens. You take the last look.

| Check | What it looks for |
|---|---|
| **Room** | Every lens-like glint around you, and the way back to each one |
| **Object** | A lens in one thing, such as a clock or a charger |
| **Infrared** | Infrared light from night-vision cameras |
| **Wi-Fi** | Cameras on the network you joined |

A small AI on the phone puts the measurements into plain words. **It never decides what gets marked.** It's an optional
download, once, and then works offline.

<details>
<summary><b>The technical part</b></summary>

<p align="center"><img src="docs/architecture/architecture.png" alt="Architecture: a React Native app over a Kotlin module with Camera2, OpenCV and on-device AI; Python tools on the laptop." width="100%"></p>

```mermaid
flowchart LR
    A["Camera2 burst<br/>torch ON ×4 · OFF ×4"] --> B["Per view<br/>lit − unlit residual<br/>→ glint blobs"]
    B --> C["Across 3–5 views<br/>ORB + RANSAC<br/>→ tracks on the object"]
    C --> D["Score<br/>torch gain · drift · persistence<br/>shape · isolation · strength"]
    D --> E{"Band"}
    E --> F[Look closer]
    E --> G[Uncertain]
    E --> H[Probably ordinary]
    F & G --> X["On-device AI<br/>explains the measured facts<br/>(validator blocks overclaims)"]
```

| Stage | What happens | Where |
|---|---|---|
| Capture | Camera2 with metering under the torch, exposure, white balance and focus locked (flicker-safe 10 ms), a repeating burst `[torch ON ×4, OFF ×4]`, frames near each switch dropped (rolling shutter), and views gated by the gyro | `GlintCamera.kt` |
| Per view | Lit against unlit: the residual from a smooth diffuse-gain model (texture cancels), tolerant of hand shake, then top-hat filtering and blobs | `GlintPipeline.kt`, `tools/pipeline.py` |
| Across views | ORB + RANSAC homography on CLAHE'd lit frames, giving tracks on the object | same |
| Decision | Torch gain · drift · persistence · shape · isolation · strength → a score → *Look closer / Uncertain / Probably ordinary*, with reasons | same |
| Explain | Code turns measurements into facts. The on-device LLM rewrites them in plain words, and a validator rejects anything ungrounded (template fallback) | `LlmEngine.kt`, `src/lib/explain/` |

Two more tests are experimental and not yet proven on a phone: [Lights-off](docs/DARK_TRIGGER.md) checks whether infrared
reacts to our light, and [Two-light](docs/TWO_LIGHT.md) lights a spot from two sides to tell a lens from a shiny surface.

</details>

## How good is it?

We froze the detection first and then took new test scans, up close:

| | Lenses found | False alarms per scan |
|---|:---:|:---:|
| Just a torch (the 10 brightest spots) | 3 of 5 | 9.5 |
| **GlintGuard on the phone** | **4 of 5** | **2.5** |

This is a **small test**: one room at night, one phone and two kinds of lens. We haven't measured tiny hidden cameras or
whole rooms this way yet. Details and misses are in [`docs/RESULTS.md`](docs/RESULTS.md).

## What it can't do

- **It can't tell you that a room has no cameras.** It shows you where to look.
- It can miss a lens that faces away from you, is covered or sits behind dark glass.
- The Wi-Fi check sees only the network you joined. A camera that records to a card won't be there.
- It doesn't find microphones.

## Privacy

Photos, scans and AI answers stay on the phone. The app goes online for two things:

- **New versions.** Once a day it asks GitHub if there is one, and downloads it on Wi-Fi. You can switch that off in
  Settings → Updates.
- **The AI and the 3D room.** They come from Hugging Face, once, only if you ask for them.

Both sites can see your internet address, as any website can. Nothing about your scans is sent. The Wi-Fi check talks only
to devices on your own network.

## First on the iQOO 16: check these before anything else

At the Final we get 30 hours with the iQOO 16. Everything so far was measured on a Samsung A52s, so run this list **in
order, before building or changing anything**. At the Final three people share the list: there the issues and
[`docs/FINAL.md`](docs/FINAL.md) say who does which check and when. Write each result down. If step 4 or 5 fails, stop and fix that first:
the rest depends on it. What the phone has and how we use it is in [`docs/IQOO16.md`](docs/IQOO16.md).

<details>
<summary><b>The 12 checks, in order</b></summary>

| # | Check | How | Good | If not |
|---|---|---|---|---|
| 1 | [ ] The phone lets us work | Allow USB debugging and installing our APK. Battery saver off. Install, then check the version in Settings | App opens | Ask the organisers. Move files by phone hotspot |
| 2 | [ ] AI model | Settings → On-device AI. Start with **Fast** (404 MB), then **Detailed** (737 MB) | "Ready" and the self-test passes | Use Fast. Results still show with the standard text |
| 3 | [ ] Camera details | Settings → Developer → **Camera probe**. Save the output | Manual sensor and per-frame control listed, for front and rear | Note what is missing: it explains later failures |
| 4 | [ ] **Torch timing** | Developer → **Torch sync test**, 30 cm from a surface | "Torch on/off frames separate cleanly" | **Stop.** Fix the torch lag. Ignore the "lag ≤ 1" tick: up to v1.3 it can pass when the timing is wrong |
| 5 | [ ] **Object scan finds a lens** | At 1× zoom: 3 scans with a visible lens, 3 with a lens behind a 2–3 mm hole, 3 with no lens (screws, glass, a charger) | The lens is the top spot | **Stop.** Try High sensitivity, then label about 10 scans and tune with `tools/eval.py` |
| 6 | [ ] Lights on and off | Repeat one lens scan in a lit room | Lights-on warning shows; note whether the lens is still found | Demo in the dark, or inside a dark box |
| 7 | [ ] Leaving and coming back | Press Home, lock the phone, open the normal camera, then return to a scan | The camera comes back and the torch is off | Restart the app between demos and fix it |
| 8 | [ ] Room scan and Find it | One full turn, then go back to a spot | The ring stays on the object | Demo Object scan only |
| 9 | [ ] Infrared | TV remote with the rear camera: screen on, screen dim, fully dark. Then the front camera | Steady ring; note which camera sees it better | Use the camera that works, or leave it out |
| 10 | [ ] Two-light and Lights-off tests | [`docs/TEST_PLAN.md`](docs/TEST_PLAN.md), sections A and B | They pass there | Leave them out of the demo |
| 11 | [ ] Heat and battery | 10 scans in a row, unplugged. Note battery % and temperature | No heat warning | Leave gaps between scans |
| 12 | [ ] 2× and 3× zoom | Only after everything above | The lens is still found | Stay at 1× |

Bring: a second phone, a box or clock with a 2–3 mm hole, screws, a spoon, a charger, a TV remote, a dark cloth, USB
cables, a power bank and the last three APKs. The app downloads the AI models itself: bring a phone hotspot in case the Wi-Fi is slow.
</details>

## Run it yourself

<details>
<summary><b>Build it from the source</b></summary>

Requirements: Node 22+ (24 recommended), JDK 17, the Android SDK and NDK, and an arm64 Android phone with USB
debugging on.

```bash
git clone https://github.com/Pavankumar07s/glintguard.git && cd glintguard
npm install --legacy-peer-deps
npx expo prebuild --platform android --no-install
cd android && JAVA_TOOL_OPTIONS="-Djava.net.preferIPv4Stack=true" ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
adb install -r app/build/outputs/apk/release/app-release.apk   # -r keeps a downloaded AI model
```

Then, in the app, go to Settings → On-device AI → Download. It's a one-time 404 MB download over Wi-Fi, sha256-checked
and then offline.

<details>
<summary>More: dev build, checks, laptop tools, low-RAM build</summary>

- **Dev build with live reload:** `npx expo run:android`, then `npx expo start --dev-client`.
- **Checks:** `npx tsc --noEmit && npm test` · `python3 -I tools/test_pipeline.py` ·
  `python3 -I tools/test_twolight.py`.
- **Tuning on real scans:** `./tools/pull_scans.sh && python3 -I tools/eval.py --debug`. It compares GlintGuard with
  the plain-torch baseline on labelled scans.
- **Two-light frames:** `python3 -I tools/twolight.py --folder data/twolight/<id>`.
- **Low-RAM laptop:** add `--no-daemon --max-workers=2 -Dorg.gradle.parallel=false -Pkotlin.compiler.execution.strategy=in-process -Dorg.gradle.jvmargs="-Xmx2048m -XX:MaxMetaspaceSize=512m"`
  to the Gradle command.
- **Not in git:** raw scans (`data/`) are photos of real rooms and are never committed. `android/` is generated.

</details>

</details>

<details>
<summary><b>What's in the repository</b></summary>

```
src/app/          screens (Expo Router): scan, result, spot, room, find, infrared, dark-trigger, twolight, wifi, report…
src/lib/          app state, AI prompts + validator (explain/), lights-off logic (darkTrigger/), two-light logic
src/ui/           design system: theme, logo, controls
modules/glint/    Kotlin Expo module: Camera2 capture, OpenCV lens pipeline, room map, IR, two-light, Wi-Fi, on-device AI
tools/            Python reference pipeline, evaluation, two-light analysis, tests
website/          project website (GitHub Pages): https://pavankumar07s.github.io/glintguard/
docs/             plan + status log, results, test plan, specs, pitch, design boards, banner, architecture, screenshots
```

</details>

| To… | Read |
|---|---|
| Continue the work | [`docs/HANDOFF.md`](docs/HANDOFF.md) |
| See every result and its limits | [`docs/RESULTS.md`](docs/RESULTS.md) |
| Prepare for the iQOO 16 | [`docs/IQOO16.md`](docs/IQOO16.md) |
| Understand the AI | [`docs/AI.md`](docs/AI.md) |
| Compare with other research | [`docs/INNOVATION.md`](docs/INNOVATION.md), [`docs/RESEARCH.md`](docs/RESEARCH.md) |
| See the pitch | [`docs/PITCH.md`](docs/PITCH.md), [the deck](docs/GlintGuard_iQOO_Hack.pdf) |

## Licence

[MIT](LICENSE). The fonts keep their own licences (SIL OFL).
