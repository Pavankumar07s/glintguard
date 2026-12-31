# GlintGuard handoff (2026-12-19, evening)

Pavan built GlintGuard solo and is handing it to a friend, who continues from here. With Claude Code, open the
repo folder and ask "where was my friend?". `CLAUDE.md` tells Claude to read this file and explain it.

Read this, then the newest entry in `docs/PLAN.md` → "Status log".

---

## 0. Where we are now (2026-12-30, midday): read this first, it replaces sections 4 and 5

- **Final:** 2-3 Jan 2027, on a loaned iQOO 16. The demo is version 2.0 from `master` (`docs/FINAL.md`). The gate below is still open on the board.
- **On the A52s:** version 2.0.0 under the real name, with the four repairs of the 11:12 scan (branch `room-view`). "GlintGuard R3" is removed.
  Scan of 29 Dec, 13:33: the webcam was 1st with one mark, Pavan called the scan perfect.
- **On the A52s since 18:25 (commit 9e67eec):** the small room pictures on Places, in lists and in the report are drawn from the closed 3D
  room: no black gap, straight edges (`RoomSmall.kt`, `src/r3/shell/smallPictures.ts`). Rooms that are stored already get a new one in the background,
  once. Seen on the phone: both stored rooms were drawn from their real shape in 0.4 s each, no crash.
- **On the A52s since 22:30 (commit 49988b8), seen working:** two faults of the build before are repaired. The room picture turns so that the most
  important find is on it, and a report about another find makes its own (the webcam had no orange dot). The floor nobody saw takes its colour from
  real floor, not from a blanket (`docs/ROOMVIEW.md` 5.10). Log tag `GlintSmall`: "the real shape in N ms" is good, "the box instead" gives the reason.
- **Lens memory (mentor's question about training):** a laptop tool, not in the app (`tools/lens_memory.py`, `add_examples.py`, `lens_eval.py`). It uses
  Google's ready-made model. Our own network, trained once on Colab, was not better on our 11 lens spots. The memory has found no lens that the
  rules missed. Its model file and pictures are not in this repo.
- **Inside view from the real photos** (branch `floor-lap`, commit 2347433, 30 Dec midday; `SphereRun.kt` and the other `Sphere*.kt`, log tag `GlintFloor`).
  From inside, the room is no longer a model with photos glued on it: every point of the screen shows the photo of that direction, down to the feet.
  The phone makes it after a scan with the floor lap (Settings, Developer, "Floor lap" on).
  - Seen on the A52s with the kept sweep of 01:16: made in 63 s, app memory at most about 760 MB, 3.3 GB stayed free. Turning, looking down, 2x zoom: no
    seam, marks on their things. Pavan: "its great".
  - Nothing above about +16 degrees (no photo) and a plain patch of 14 degrees below the feet. Rooms without a lap show the photos of the turn alone.
  - Switch "Inside view from the photos" (Settings, Developer) off = the old view.
- **From above** (builds 9 and 10, seen on the A52s: "3d is looking good"): the floor is the same photo as from inside (`docs/ROOMVIEW.md` 5.13), also in the small pictures.
- **Build 17** (31 Dec, 05:20; on the A52s, in `master`; a whole floor turn with the guide seen working): build 16 plus: the floor turn can't be skipped by one tap on the big button any more (it cost the floor of a scan), and an interrupted one says so.
- **Build 16** (31 Dec, 03:22; on the A52s, two kept rooms made again and right): the floor under the feet is real photo wherever a photo shows it, no colour cloud on walls, the find is in the picture, fewer torn things from above (`docs/ROOMVIEW.md` 5.16), and a tilt guide in the floor turn.
  Next: why the view from above is refused in some scans of a room that others accept (`docs/PLAN.md`, 31 December).
- **Build 15** (31 Dec, 01:00; on the A52s, in `master`; infrared seen working, the kitchen sweep still to do): the order of a sweep's list (a hidden phone had been missed) and Infrared in a dark room are repaired. Next: one kitchen sweep, then infrared with a remote in a bright, a dim and a dark room.
- **Build 14** (30 Dec, 23:30; on the A52s, in `master`): build 13 lost the floor of a room when one floor photo was blurred; repaired. "Dark" is called "Infrared" and uses the back camera.
- **Build 13** (30 Dec, evening; three kept rooms seen on the A52s and right; it is build 12, which was never installed, plus a whole bed cover and fewer refused rooms): the wall behind the bed stands right, opening the camera costs only the step that was running, a percentage in "Adding the floor", second half of
  the speed work, repairs of two reviews. Build 11 stays the safe version until 13 was seen on the phone. In a new scan with build 11 the floor turn had no late frame.
- **Build 11** (30 Dec, afternoon; seen on the A52s with both kept sweeps: inside view 46.9 s, room from above 9.2 s; a new scan with it is still to come). One wall of the room of 14:25
  stands about 1 m too far back, being repaired:
  - **The floor photos can't be lost any more.** The scan of 14:25 had no floor from inside: the app was left and the phone restarted while it was being made, and the photos were only
    in memory. Now they are made first, kept encrypted on the phone until they are done, and it goes on by itself after a restart (`LapKeep.kt`, 5.15).
  - **No lag when the floor turn begins:** the distance model used the graphics chip during the lap. It waits until the lap is over (5.11). The price: about 25 s of waiting after it.
  - **A new room from above** (`Space*.kt`, 5.14): real floor, straight walls, the real furniture from the same photos. All limits come from one real room. If it doesn't fit, the old view stays.
    Known faults: the backs of things are dark, a black chair before a black curtain is ragged, the bed has a notch behind the laptop.
  - The room says "Adding the floor..." while it is being made.
  - The first half of the making uses about a quarter less processor time (laptop).
  - **To check with a new scan:** log tag `GlintFloor`, line `model` (`afterMs` small, few late frames), line `kept`; close the app 10 s after the result and open it again: the floor must come.
- **Real floor in the 3D room** (branch `floor-lap`, Settings, Developer, "Floor lap", off by default; `docs/ROOMVIEW.md` 5.11 and 5.12, log tag
  `GlintFloor`). After the first turn the app asks for a second one with the phone tilted down.
  - Recording it works on the A52s (30 Dec, 01:17): 18 of 18 parts in 28 s, nothing lost.
  - Making the floor from it: installed on the A52s on 30 Dec, 06:05 (commit 8b4ddd3), it starts; the floor itself is not tried on the phone yet. The first real floor passes on the laptop, but narrowly (11.4 mm steps, limit 12), so a new
    scan of the same floor can be refused. Then the floor stays plain, as before.
  - A rug or a chair close to the feet: refused on purpose (all 23 made-up hotel laps). Things that stand on the floor are not drawn on it.
- **Ranking, a lens on a white wall** (same branch): in the scan of 30 Dec, 01:16, the webcam was only 5th. Close to the torch the glass of the lens is lit
  too. With the repair it is 1st when the scan is replayed on the laptop; device test pending. The limit was chosen on this one scan.
- **Version 9**, what it brought:
  (details: last entries of the status log in `docs/PLAN.md`)
  - **3D room** with real distances: square walls, no black patches. When the phone was hot, the shape comes later.
  - **Detector:** the real webcam is 3rd in the newest kept recording (was 7th) and 1st in the other, replayed on the laptop.
  - **"Take me there"** recognises the room again while walking, and says "there" only for the thing itself.
  - **Safety card** before the first scan, honest empty results, "not confirmed" in the report, licences, privacy, terms (a draft).
- **App updates:** the updater inside the app is written, device test pending. The release key is made (29 Dec, Pavan has it); it is pinned in the
  build copy only, not in this branch, until the name is decided.
- **2.0.0 under the real name** (signed with the release key) went over v1.4.1 on the A52s on 29 Dec with adb: it starts, no crash, and the camera
  permission stayed. Still to look at: old scans, settings, AI model. The first try was refused (see the status log); `tools/release.sh` is repaired.
- **First scan with 2.0.0 (29 Dec, 11:12)** showed four faults: the webcam was only 4th and 5th in the list (one thing, two marks), its close-up said
  "no lens", and a photo of another thing was shown. All four are repaired in the code and pass on the laptop; device test pending. Details: status log.
- **v1.4.1** is no longer on the A52s. Going back means uninstalling 2.0.0, which deletes its scans.
- **CI/CD on GitHub** since 29 December: checks on every push, a test build, a release workflow that waits for the owner. See `docs/CICD.md`.
- **New website:** live since 29 December. Its button still gives v1.2.
- **No new public release** before the Final is over (Pavan, 29 Dec). Reason: the Cup terms say "Carrying in a completed product is not allowed"; ask the
  organiser what may be brought along.

**Next, in order**
1. Done with build 5: opened, rooms rebuilt, "Take me there", heat (thermal 3 after a scan).
2. Pavan scans the room again, webcam on the trolley handle, then with a different camera (a second phone) as a fair test.
3. **Gate, 30 Dec:** Round 3 is the demo only if scan, result, find and report work 5 times in a row. Otherwise decide again what is shown, and write the result on the board card.
4. Before 2 January: torch distance test on the A52s (`docs/IQOO16.md`), pinhole test (6 scans with a hidden lens, 6 without),
   Infrared with a TV remote, labelled close-ups. Watch the heat: the phone reached thermal level 3 in the version 8 test.
5. On the iQOO 16: `docs/FINAL.md` and issue #5. They split README, "First on the iQOO 16", over the three lanes.

---

## 1. The project in one minute

- **What:** GlintGuard is an Android app that helps you find hidden camera lenses with only a phone.
  - **Torch on/off:** the torch pulses while you take small steps, and the app tracks every glint. A lens
    reflects light straight back (the "cat's-eye" effect), so its glint appears only with the torch and stays pinned
    to one spot on the object. Screws, glass, glossy plastic and LEDs behave differently and are ignored.
  - **Everything runs on the phone.** Nothing is uploaded, and there is no account.
  - **It never says "safe"**; it only ranks spots worth checking.
- **Competition:** iQOO Builders Cup 2026, Smart Living track. Team Xor7.
- **Round 2 scoring:** Technical 35, Innovation 20, Business viability 20, Phone readiness 15, Video 10.
- **Deadlines:**
  - **Round 2 is due 2026-12-20:** working APK, repo link, demo video, deck.
  - **We are in the top 15** and invited to the Final.
  - **Final on Jan 2–3, 2027 (moved from Dec 26–27), on a loaned iQOO 16** (Snapdragon 8 Elite Gen 6). HackTracker logs
    battery, temperature, CPU and AI steps.
- **Stack:**
  - Expo SDK 58 / React Native 0.88, with Expo Router screens in `src/app/`.
  - A local Kotlin Expo module in `modules/glint`, using Camera2, OpenCV 4.13, LiteRT-LM 0.21 (on-device AI) and
    Kotlin 2.3.21.
  - Python reference tools in `tools/`.
- **Test phone so far:** Samsung Galaxy A52s 5G, package `com.redstring.glintguard`. All results and tuning come from
  this phone. A different phone may need re-tuning; see §7.

## 2. Setup on a new laptop

Requirements: Node 22+ (24 recommended; the tests run `.ts` directly), JDK 17, the Android SDK and NDK, Python 3 with
`numpy` and `opencv-python`, and an arm64 Android phone with USB debugging on.

```bash
git clone https://github.com/Pavankumar07s/glintguard.git && cd glintguard
npm install --legacy-peer-deps   # plain npm install fails on a react-dom peer conflict (2026-12-27)
npx expo prebuild --platform android --no-install   # generates android/ (not in git)
cd android && JAVA_TOOL_OPTIONS="-Djava.net.preferIPv4Stack=true" ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
adb install -r app/build/outputs/apk/release/app-release.apk
```

- **Low RAM** (under about 12 GB, or the laptop freezes): add
  `--no-daemon --max-workers=2 -Dorg.gradle.parallel=false -Pkotlin.compiler.execution.strategy=in-process -Dorg.gradle.jvmargs="-Xmx2048m -XX:MaxMetaspaceSize=512m"`.
- **IPv4 flag:** `-Djava.net.preferIPv4Stack=true` stops Gradle downloads from timing out over IPv6.
- **Build time:** the first build takes a long time. After `expo prebuild` (needed after changes to the icon or splash
  in `app.json`) the next build is a full one again.
- **AI model:** in the app, go to Settings → On-device AI → Download. It downloads once over Wi-Fi from Hugging Face and
  is sha256-checked. Never `adb uninstall` the app: that deletes the model. Always use `install -r`.
- **Dev mode with live reload:** `npx expo run:android`, then `npx expo start --dev-client`.

**Checks (all passed at handoff):**

```bash
npx tsc --noEmit
npm test                           # 107 tests: 106 pass, 1 skipped (replay_real needs device traces not in git)
python3 -I tools/test_pipeline.py  # ALL OK
python3 -I tools/test_closeup.py   # ALL OK
python3 -I tools/test_twolight.py  # ALL OK
```

## 3. What is done

| Feature | Where to find it | Status on the A52s |
|---|---|---|
| **Object scan:** torch on/off glint pipeline across 3–5 views | Home → Start object scan · `GlintCamera.kt`, `GlintPipeline.kt`, `tools/pipeline.py` | Working. Held-out test: **4/5 lenses, 2.5 false alarms per scan, against 3/5 and 9.5 for a plain torch** (`docs/RESULTS.md`) |
| **Room scan + Find it:** 360° map of glints. Find it turns you back to a spot by gyro heading, then locks onto it visually ("LOCKED ON") | Home → Room scan · `RoomProcessor.kt`, `OrientationHub.kt`, `TargetLock.kt` | Working; lock thresholds not tuned yet |
| **Infrared:** live rings on IR LEDs (night-vision cameras) | Home → Infrared · `IrDetector.kt` | Working; thresholds not tuned yet |
| **Wi-Fi check:** finds cameras on the same network (ONVIF, SSDP, RTSP, HTTP) | Home → Wi-Fi · `NetScanner.kt` | Working |
| **Room report:** one list of every spot to check | Report · `report.tsx` | Working |
| **On-device AI:** a small LLM (LFM2.5-350M) explains results in plain words. It never decides what is flagged, and a validator rejects any claim not grounded in the measurements | Settings → On-device AI · `LlmEngine.kt`, `src/lib/explain/`, `docs/AI.md` | Working on CPU (the A52s GPU outputs garbage, so the app falls back to CPU automatically). Warm: ~0.5 s load, ~4 s to the first word, 15–17 tok/s |
| **Lights-off test (Dark Trigger).** *New, 2026-12-19* | Infrared → **Lights-off test** · `dark-trigger.tsx`, `src/lib/darkTrigger/`, `DarkSession.kt`, `docs/DARK_TRIGGER.md` | Built, reviewed, unit-tested on simulated cameras. **Not yet tested on the phone** |
| **Two-light lens test.** *New, 2026-12-19* | Spot → **Check with two lights**; dev capture in Settings → Developer → Torch sync test → **Two-light capture** · `twolight.tsx`, `src/lib/twolight.ts`, `TwoLight.kt`, `TwoLightAnalyzer.kt`, `tools/twolight.py`, `docs/TWO_LIGHT.md` | Built, reviewed, unit-tested. **Not yet tested on the phone (go/no-go pending)** |
| **Design:** Pavan's own system (split-circle logo, splash, intro storyboard, welcome orbit) | `docs/design/*.dc.html`, `assets/` | Done. **Refine it; don't replace it** |

### How the two new features work, in plain words

**Lights-off test.**
- Most hidden night-vision cameras have a light sensor. When the room goes dark they switch on infrared LEDs; you can't
  see them, but a phone camera shows them as purple dots. Under bright light they switch the LEDs off again after a
  short delay.
- With the phone resting, you switch the room lights off. The app then flashes its own light on a timed schedule: the
  torch with the rear camera at about 1 m, or a white screen with the front camera at 30–50 cm.
- It checks that an IR glow switches off after our light and back on after it, twice, with the same delay.
- The result is "reacted", "possible", "steady", "none" or "inconclusive", with timings. A TV remote, charger LED or
  lamp does not follow our schedule, so it is never "reacted".
- Spec and adversarial review: `docs/DARK_TRIGGER.md`. Where the two disagree, the "Review (corrections win)" section
  wins.

**Two-light lens test.**
- Lenses retroreflect: they send light back to where it came from, in a narrow beam.
- The front camera watches the object while the screen lights it from two places, then shows black:
  1. A white band at the top, next to the camera.
  2. A white band at the bottom, about 12 cm away.
  3. An all-black screen.
- How to read it:
  - Bright only under the top band → "Behaves like a lens".
  - Bright under both bands → "Shiny surface".
  - Bright even when black → "Something glows on its own".
- It works only at 20–40 cm, and best in the dark (the screen is a weak light).
- **Why the screen and not the torch:** the torch is on the back and the screen on the front, so the torch can't light
  the front camera's view.
- Screen brightness is held at 1.0 and only the pixels switch, because brightness changes take about 1.4 s.
- Spec and review: `docs/TWO_LIGHT.md`.
- Kill switch: Settings → Developer → Two-light test (`twoLight` in `src/lib/settings.ts`, off by default) shows or hides the user-facing entries.

### Commit history (newest first, before this handoff)
- `b11bb1a` Docs: status, phone test plan, handoff.
- `00cebc1` Dark Trigger + Two-light: 14 verified review findings fixed.
- `902fc0f` Dark Trigger + Two-light implemented and integrated.
- `04fd6bc` Settings "Show intro again"; README features and measured results; AI numbers.
- Before that: the object scan, room scan, Find it, infrared, Wi-Fi, AI and design work (see `docs/PLAN.md`).

## 4. Exactly where Pavan stopped (2026-12-19, ~16:40)

- The latest release APK (with both new features) was built and **installed on the A52s**. Laptop checks all pass.
- Pavan was about to start the **Two-light Gate A** phone tests (step 1 below). **None of them have been run yet.**
- A live log was being recorded over USB, but the USB connection kept dropping. Each two-light run saves its frames on
  the phone anyway, so the cable is needed only to copy them off afterwards.

## 5. What to do next, in order

Full pass criteria: `docs/TEST_PLAN.md` → "Next on the phone (2026-12-19)".

### Step 1: Two-light go/no-go (Gate A), about 20 minutes
**You need:** a dark room, a second phone (its camera is the "hidden lens"), a spoon or bottle cap, and white paper.

1. Start a log on the laptop:
   `adb logcat -c && adb logcat -v time -s GLINT_2L:I GLINT_DARK:I GLINT_IR:I ReactNativeJS:I AndroidRuntime:E > twolight_log.txt`
2. For each run:
   - In the app, go to Settings → Developer → Torch sync test → **Two-light capture** → **Run two-light capture**.
   - Turn the phone so the **screen faces the object**.
   - Hold the phone by its sides, with no fingers on the screen (especially the bottom), elbows on a table.
   - Hold still until it says it's done.
3. The runs:

   | Test | Aim the screen at | Runs | Pass |
   |---|---|---|---|
   | T0 | A far wall (> 2 m), then white paper at 30 cm | 1 + 1 | Wall: `low_contrast`. Paper: `L_ms` 20–80, steady exposure, `mode aeLock` |
   | T0b | Open space or a far wall | 3 | No `spot` lines (a spot here is a flare "ghost") |
   | T2 | The second phone's rear camera, facing our screen | 20 cm ×1, **30 cm ×3**, 40 cm ×1 | `q ≤ 0.30` on at least 2 of the 3 runs at 30 cm → "Behaves like a lens" |
   | T10 | The back of a spoon or a bottle cap | 20 cm, 30 cm | Never "lens" |

4. Copy the frames off and analyse them (**pull only, never push into that folder**):
   ```bash
   adb pull /sdcard/Android/data/com.redstring.glintguard/files/twolight/ data/twolight/
   python3 -I tools/twolight.py --folder data/twolight/<id> --compare twolight_log.txt
   ```
5. Decide:
   - **Go:** T2 passes, T0b has no ghosts and T10 has no lens. Make `twoLight` default to true, tune thresholds if needed,
     and record the numbers in `docs/RESULTS.md`.
   - **No-go:** leave the Developer switch off, and write down what was measured in
     `docs/RESULTS.md` (an honest negative result is fine for the pitch). Update the README table row.

### Step 2: Lights-off test with a TV remote, about 20 minutes
There is no real night-vision camera, so a **TV remote plays the camera**: you press it when a camera would switch its
IR on. Use a button that does nothing, and keep any TV out of the beam. Rest the phone on a box, with the room light
on a switch.

| # | Do | Pass |
|---|---|---|
| D0 | Plain Infrared screen, dark room, remote held: try the rear camera (about 1 m), then the front (30–50 cm) | Note which camera shows the stronger ring; use it for the rest |
| D1 | Infrared → Lights-off test → Start (lights **on**). When told "Turn the room lights off now", do it. Hold the remote button the whole time | Not "reacted" (`steady`) |
| D2 | Same, but act like a camera. Two seconds after the lights go off, press and hold. **Let go when the phone's light comes on.** Two seconds after it goes dark, press and hold again. Repeat for the second flash | **"reacted"**, delays about 2 s |
| D3 | Press at random | Not "reacted" |
| D4 | No remote; decoys in view (phone lenses, screws, keyboard) | "none" |
| D6 / D7 | Lights back on mid-run / pick the phone up mid-run | "inconclusive" |
| D9 | Back, Home and screen-off during a run | Torch off at once, brightness back to normal, no white screen left |

Log tag: `GLINT_DARK`. In the pitch say "timing logic tested on simulated cameras and a hand-timed remote". Only a
real night-vision camera (D12) supports a stronger claim.

### Step 3: Older tuning tests (if time allows before Dec 20)
- **Find it lock:** Room scan → Find it on a spot, and watch for the blue "LOCKED ON" ring. Use logs
  `GLINT_LOCK|GLINT_FIND`, then tune `LOCK_SCORE` / `LOCK_MARGIN` in `TargetLock.kt`.
  *2026-12-20: the blue ring now stays on the object while the phone moves (world-anchored, `src/lib/findRing.ts`;
  sub-pixel match and 5 sizes in `TargetLock.kt`). Built, emulator smoke test clean; device test pending: check the
  ring sits on the prop while panning slowly, and note `ms` in `GLINT_LOCK` (cost per match).*
- **Infrared rings:** a TV remote in the dark; the rings should not blink. Log `GLINT_IR`, then tune the thresholds in
  `IrDetector.kt`.
- **Backpack false alarms:** object-scan a leather backpack with "Save scans on this phone" on, label it, then
  `./tools/pull_scans.sh && python3 -I tools/eval.py --debug`.
- **Before submitting:** run TEST_PLAN "must do" items 1–4: release smoke test, decoy-only scans, lights-on scans and a
  demo rehearsal.

### Step 4: Round 2 submission (due 2026-12-20)
- [x] **APK:** published as GitHub release `v1.0-round2` (https://github.com/Pavankumar07s/glintguard/releases/latest),
  built from commit `00cebc1`. After any code change, rebuild and upload a new release (`gh release create`).
- [ ] **Voice APK:** `dist/GlintGuard-1.0.0-voice.apk` (84 MB, not in git; 2026-12-20) adds the recorded ElevenLabs
  voice prompts. Not released yet: upload it as a new GitHub release once heard on a phone.
  Build from a folder whose path has no `!`, or Gradle fails (see the PLAN status log, 2026-12-20).
- [ ] **Lights-on warning fix (2026-12-20):** v1.1 never showed the warning in a steadily lit room (Android's light
  sensor only reports changes; see the PLAN status log). Fixed in `src/lib/roomLight.ts` (`holdLatest`) and
  `src/lib/useRoomLight.ts`. Now spoken with a recorded ElevenLabs clip and shown as the design's notice chip.
  Device test pending: open Object scan with the lights on (banner + voice), switch them
  off (banner clears). Released as v1.2 (https://github.com/Pavankumar07s/glintguard/releases/tag/v1.2, latest);
  passed on an Android 35 emulator, real phone still pending.
- [ ] **Demo video:** 60–90 s; the script is in `docs/PITCH.md`. Show the object scan finding a phone lens, the room
  scan and Find it, Infrared, and the two new tests if they passed.
- [ ] **Deck:** update `docs/GlintGuard_iQOO_Hack.pdf`, the idea-round deck. Its editable source file isn't in this
  repo, so ask Pavan where it is.
  - **Add business-viability slides** (20 points, the weakest area). Cover who pays (travellers, Airbnb guests,
    hostels, women's safety, hotels), the free core plus paid features, B2B audits for hotels and rentals, and the
    market.
  - **Add the measured results** from `docs/RESULTS.md`.
- [ ] **Repo link:** https://github.com/Pavankumar07s/glintguard. Make sure the README is current.

### Step 5: Final prep (Jan 2–3, 2027, iQOO 16)
- At check-in, run the camera probe and the torch sync test on the iQOO 16 (Settings → Developer).
- Re-run 5–10 scans; thresholds were tuned on the A52s.
- Download the "Detailed" AI model on venue Wi-Fi and try the GPU (TEST_PLAN AI tests T2–T4, T9).
- Measure battery and temperature over 10 scans in a row; HackTracker scores this.

## 6. Code map

```
src/app/            screens (Expo Router): index (home), scan, result, spot, room, room-result, find,
                    infrared, dark-trigger, twolight, wifi, report, settings, guide, intro, welcome,
                    dev: probe, sync (torch + two-light capture), parity
src/lib/            store.ts (app state), settings.ts, theme.ts, feedback.ts (voice/haptics),
                    explain/ (AI prompts, validator, templates), darkTrigger/ (decision logic), twolight.ts
modules/glint/android/src/main/java/expo/modules/glint/
                    GlintCamera.kt (Camera2 capture), GlintPipeline.kt (lens decision), GlintModule.kt (JS bridge),
                    RoomProcessor / OrientationHub / TargetLock (room scan, Find it), IrDetector (infrared),
                    DarkSession / ScreenLight / ExposureLock (lights-off test), TwoLight / TwoLightAnalyzer,
                    LlmEngine / ModelStore / ModelCatalog (on-device AI), NetScanner (Wi-Fi)
tools/              pipeline.py (Python reference), eval.py, twolight.py, test_*.py, *.test.mjs, pull_scans.sh
docs/               PLAN (status log), TEST_PLAN, RESULTS, AI, DARK_TRIGGER, TWO_LIGHT, INNOVATION, PITCH, RESEARCH, design/
```

Logcat tags:
- `GLINT_2L`: two-light.
- `GLINT_DARK`: lights-off.
- `GLINT_IR`: infrared rings.
- `GLINT_LOCK` / `GLINT_FIND`: Find it.
- `GlintAI`: AI steps.
- `GLINT_AI_REJECTED`: model text the validator rejected.

## 7. Lessons from the phone (save yourself the debugging)

- **Torch timing:** on the A52s rear camera the torch lags 0 frames, but rolling shutter smears the **last** frame of
  each torch run. Drop frames at both ends of every run.
- **Dim rooms:**
  - With exposure locked, unlit frames are nearly black, so align views on CLAHE'd **lit** frames.
  - Meter with the torch **on**.
- **Glossy edges** barely move between views, so isolation (residual area against blob area) rejects them, not drift.
- **Front camera (A52s)** is LIMITED, with no manual sensor control, but AE/AWB lock works. The two-light test relies
  on that.
- **A52s GPU and LiteRT-LM** output only `<|pad|>` tokens. The engine detects this and uses the CPU.
- **Room scan** uses the `GAME_ROTATION_VECTOR` sensor; the magnetometer-based one was several degrees off indoors.
- **adb:**
  - `adb push` of big folders can fail with EOF.
  - **Never push into the app's files folder**: the app silently stops saving. Pull only.
- **New phone, new thresholds.** Everything was tuned on one A52s in one room at night. On a new phone, re-run the
  camera probe, torch sync and a few labelled scans first.

## 8. Working style Pavan wanted

- Work autonomously: fix problems and move to the next step without asking. Stop only for things that need a person
  (phone handling, props, lights) or for outward actions (submitting, publishing).
- Explain results in plain words, with measured numbers. Never overclaim.
- Keep the docs current: tick items off here and add dated entries to the status log in `docs/PLAN.md`.

## 9. Open questions for Pavan
- Is a real night-vision camera available? With one, the Lights-off test (D12) could be proven for real.
- Where is the deck's editable source file (PPT, Canva or Google Slides)?

## 10. Website (added 2026-12-20)
- Live at https://pavankumar07s.github.io/glintguard/ (GitHub Pages, served from the `gh-pages` branch).
- Source: `website/` on master. It's one static `index.html` (no build step) plus `assets/`, in the app's design
  system (Geist / IBM Plex Mono, brand blue `#456BEE`, no gradients).
- To publish changes, commit to master, then run:
  `git push -f origin $(git commit-tree $(git rev-parse HEAD:website) -m "Website build"):refs/heads/gh-pages`
- Everybody commits and pushes with their own GitHub account, without any "Co-Authored-By" line. The website is published only by **Pavankumar07s**.
