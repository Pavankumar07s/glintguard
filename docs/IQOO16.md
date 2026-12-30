# GlintGuard on the iQOO 16: the plan

28 December 2026, for the team at the Final (2 and 3 January 2027). None of us has held this phone, and nothing here was measured on it.

- **Do the checks first:** [README, "First on the iQOO 16"](../README.md#first-on-the-iqoo-16-check-these-before-anything-else). This plan adds to that list and does not repeat it.
- **CONFIRMED** = the maker, Google or Android says so. **REPORTED** = press, a database or another developer. **UNKNOWN** = read it from the phone. **OWN** = measured by us from a picture. **CALCULATED** = our arithmetic.
- **Every gain below is "expected, to be tested".** We have no detection result from this phone.
- **Hours are rough guesses** for one person, tests included. The project has no record to base them on.

## 1. In ten lines

1. **Biggest risk: the torch.** It sits about 34 to 56 mm from the lenses, against about 13 mm on the A52s (OWN; 23 mm if its main camera is the top lens, not the middle one). Lens reflections come back close to the torch, so a scan at 25 cm may show a weaker glint. Nobody has measured how much.
2. **Likely answer:** scan from about 1 m with 2x or 3x zoom. This is also the best use of the zoom.
3. **Gain:** a brighter main camera and a 3x telephoto, which the A52s does not have.
4. **Not certain:** asking for 3x does not prove that we get the telephoto. The app must read which lens was active.
5. **The telephoto is for looking from afar,** not for close-ups. Its closest focus is UNKNOWN; the related iQOO 16s is reported at about 55 cm.
6. **Gain:** enough memory and speed to try our larger language model on the CPU. No NPU at this Final.
7. **Gain:** a brighter screen for the two-light test, and an infrared emitter that may work as a test source.
8. **Could break:** torch timing, exposure, thresholds, front camera timing, background downloads.
9. **Do now:** the torch distance test on the A52s (section 3). It needs no iQOO and no code.
10. **Rule:** scan, result, find and report must work before we add anything.

## 2. The hardware that matters to us

The Indian model is not out yet: launch on 7 January 2027 is REPORTED ([Gizbot](https://www.gizbot.com/mobile/news/iqoo-announces-launch-date-for-iqoo-16-and-iqoo-16s-in-india-what-to-expect-130143.html)), and we found no Indian spec page. The loaned phone may be Chinese, global or pre-launch Indian.
Sources: **G** = [iQOO global sheet](https://www.iqoo.com/en/products/param/iqoo-16), **M** = [iQOO Malaysia page](https://www.iqoo.com/my/products/iqoo-16), **C** = [vivo China sheet](https://www.vivo.com.cn/vivo/param/iqoo16), **P** = [vivo China product page](https://www.vivo.com.cn/vivo/iqoo16/).

| Part | What we know | Status | For us |
|---|---|---|---|
| Main camera | 50 MP, f/1.68 (G), 1/1.3" (M, P) | CONFIRMED | Scanning |
| Telephoto | 50 MP periscope, f/2.65 (G), Sony, 1/1.95", 3x optical (M, P) | CONFIRMED | Looking from afar |
| Telephoto, closest focus | iQOO 16s about 55 cm ([Smartprix](https://www.smartprix.com/bytes/i-took-500-photos-with-the-iqoo-16s-heres-what-i-found/)); iQOO 15: no close focusing ([GSMArena](https://m.gsmarena.com/iqoo_15-review-2905p5.php)) | UNKNOWN for this phone | Assume 0.6 m or more |
| Telephoto in our app | A developer's log from a vivo X300 showed zoom that never left the main camera in one app ([log](https://github.com/Lm1111z/vivotgcamfixtry1/blob/HEAD/CHANGELOG.md)); [Prism RAW](https://github.com/PredatorWoah/Prism-RAW) opens it on other vivo phones | UNKNOWN | Features 1 and 4 |
| Stabilisation | Rated CIPA 5.5 (main) and 5.0 (telephoto) (M, P) | CONFIRMED | Less shake at 3x |
| Ultrawide | 50 MP, f/2.05 (G), 1/2.75" (P) | CONFIRMED | Not for detection |
| Torch position | Opposite top corner from the cameras ([GSMArena](https://www.gsmarena.com/heres_your_first_look_at_the_upcoming_iqoo_16-news-74573.php)); 34, 49 and 56 mm to the lenses, give or take 1 to 2 mm | REPORTED; distances OWN | Section 3 |
| Torch levels, delay, dimming | – | UNKNOWN | Section 3, feature 3 |
| Front camera | 32 MP, f/2.2 (G, C), fixed focus ("FF", C) | CONFIRMED; focus on the China sheet only | Two-light; Infrared only when the back camera sees none |
| Which camera sees infrared | – | UNKNOWN | TV remote test |
| Infrared emitter | Listed (G, C). Reviews disagree on the place: top edge ([Jagat Review](https://gadget.jagatreview.com/2026/12/review-iqoo-16-smartphone/)) or back ([NasiLemakTech](https://nasilemaktech.com/iqoo-16-review/)) | CONFIRMED; place and use by our app UNKNOWN | Feature 7 |
| Laser, depth sensor, ultrawideband | On no maker sheet we found | Treat as absent | Plan nothing on them |
| Colour temperature and flicker sensor | Colour: G and C. Flicker: C only | CONFIRMED; no access for apps known | No plan |
| Screen | 6.85", 3168 x 1440, 165 Hz (G) | CONFIRMED | Two-light, room picture |
| Brightness | 2800 nits full screen, 10,000 in small HDR areas (G). The maker names photos in Albums and HDR video as the cases (M) | CONFIRMED | Our app may get less |
| Brightness by hand | 1100 nits at most ([FoneArena](https://www.fonearena.com/blog/492215/iqoo-16-display-specs.html)); 915 measured indoors ([Jagat Review](https://gadget.jagatreview.com/2026/12/review-iqoo-16-smartphone/)) | REPORTED | Feature 5 |
| Chip | Snapdragon 8 Elite **Extreme** Gen 6 (G). Our documents often leave out "Extreme" | CONFIRMED | AI, speed |
| Memory | 12 or 16 GB. 16 GB + 1 TB is listed only for China | CONFIRMED | Larger AI model |
| Battery | 8300 mAh global (G), 8400 mAh China (C) | CONFIRMED; India UNKNOWN | 10-scan test |
| Wi-Fi | 2.4, 5 and 6 GHz global (G); 2.4 and 5 GHz China (C) | CONFIRMED; India UNKNOWN | Wi-Fi check |
| Software | Android 17, OriginOS 7 (G) | CONFIRMED | Section 3 |
| ARCore | Listed only under Android (China) ([Google](https://developers.google.com/ar/devices)) | CONFIRMED | Not used |

## 3. Must work

In this order; an early problem spoils everything after it. Kotlin files are in `glintguard/modules/glint/android/src/main/java/expo/modules/glint/`. F-numbers are findings of our own code review of 27 December.

| # | What could fail | How we make sure |
|---|---|---|
| 1 | **Installing.** USB debugging will be allowed (Pavan, 28 December). OriginOS may also ask for "Install via USB" or a vivo account (weak source), but the terms forbid personal accounts on the phone ([terms](https://iqoobuilderscup.reskilll.com/terms)) | Try it in the first ten minutes. Write down `Build.MODEL` (V2606A = Chinese model). Backup: share the APK by hotspot |
| 2 | **Torch timing (F0).** The LED may react later than on the A52s. `TorchLag.kt` now measures this on every phone, but was only tried on the A52s | Developer, Torch sync test (`src/app/sync.tsx`). "Separate cleanly" must be green. Stop if it is not |
| 3 | **Weak glint, because the torch is far away.** Details below the table | Distance test before any tuning |
| 4 | **Lens switching.** The phone may change camera by itself, even at 1x when close. `noteCapture()` in `GlintCamera.kt` drops such cycles, but only if the phone reports the lens | Read `activeLens` and `lensSwitches` in `meta.json`. If it says "unknown", cover the lenses one by one |
| 5 | **Dark frames (F3).** Digital boost used while metering is saved, not corrected | If `meteredBoost` is above 100 and pictures are dark, correct it in `lockAndPulse()`, then repeat the lens scans |
| 6 | **Picture processing (F2)** may smooth away a 1 to 3 pixel glint | Look at `processing` in `meta.json`. Compare default and off on one lens before changing anything |
| 7 | **Thresholds (F5)** were tuned on the A52s and are fixed in the APK (`Params` in `GlintPipeline.kt`, copy in `tools/pipeline.py`) | Build the Developer override before the Final. Tune once, on about 10 labelled scans, with `tools/eval.py` |
| 8 | **Ring beside the object.** Uses the first reported focal length (`GlintCamera.kt`, `focalPx`) and a fixed 60 ms delay (`src/lib/findRing.ts`, F11) | Find it on a clear object: ring off while still = focal length; off only while turning = delay |
| 9 | **Front camera (F7).** Manual exposure would run for the first time (`twoLightMode()` in `ExposureLock.kt`) | Add a Developer switch that forces `aeLock`. If neither works, leave two-light off |
| 10 | **Screen rate (F6).** Two-light trusts the rate it asked for (`ScreenLight.kt`, `startTwoLight()` in `GlintCamera.kt`) | Measure the real rate during the countdown |
| 11 | **AI (F15, F16, F19).** The phone will pick the 1.2B model, for which we have no recorded run. It reloads before each answer after the first. Round 3 and v1.4.1 are separate apps, so each needs its own model file. OriginOS may stop a background download | Install Fast first. Download with the app open and the screen on |
| 12 | **Heat.** The A52s reached "severe" after about 7 minutes of testing on USB power; the app then skips the AI text (`DeviceBudget.kt`) | 10-scan test. Leave gaps before the demo |
| 13 | **OriginOS extras:** notification, tile, widgets, app lock, voice questions. A Chinese unit may lack an English voice or speech recogniser | Try each once. Don't demo what fails. Recorded clips don't need the system voice |
| 14 | **Larger, sharper screen** (6.85", 1440 wide) | Go through every screen once at the default font size and once at the largest |

**Checked today on the laptop:** both APKs (v1.4.1 and R3 v7) target Android 16 (36), so the new local-network permission of Android 17 does not apply ([Android](https://developer.android.com/privacy-and-security/local-network-permission)). **Do not raise the target before the Final.** Their native libraries are also aligned for phones with 16 KB memory pages.

### The torch problem in numbers (CALCULATED)

| | A52s at 0.23 m | iQOO at 0.23 m | iQOO at about 0.9 m, 3x |
|---|---|---|---|
| Angle between torch and camera | 3.2° | 12 to 14° | 3 to 3.6° |
| Pixels across the lens | 100% | about 90% at 1x | about 70% |
| Torch light on the object | 100% | same, if the torch is equally strong | about 7% |

- Assumed: A52s torch 13 mm from its main camera (cover its lenses to check), iQOO main camera 24 mm and telephoto 73 mm equivalent. Main and telephoto are probably the two lenses at 49 and 56 mm; which is which is UNKNOWN.
- How fast a glint fades with this angle is UNKNOWN. If it falls with the angle to the power 1, 2 or 3, it is about 4, 14 to 19, or 54 to 80 times weaker at the same distance. Screws and shiny plastic should fade less (expected, to be tested).
- So the README's scan at 30 cm may fail while the app itself is fine. **If step 5 there fails, do the distance test before calling it broken.**
- A **room scan** is probably hurt less: at 2 m the angle is about what the A52s has at 0.5 m, but little torch light arrives there.
- From 1 m, five views 3° apart mean moving about 20 cm sideways, against about 5 cm at 25 cm. The instruction and the voice prompt must say so.

**Torch distance test, before 2 January (about 1 hour, no code):** use a second phone's torch beside the A52s at 13, 34, 49 and 56 mm; at 0.3, 0.5, 1 and 1.5 m from a lens behind a 2 to 3 mm hole. Use the phone's own camera app in Pro mode (ISO, shutter and focus fixed), one photo with that torch on and one with it off, and compare the glint with the surface around it. Repeat one row with a screw. If the glint at 49 mm and 30 cm is more than about 3 times weaker than at 13 mm, plan on 1 m (our own limit, not a known one).

**Distance test on the iQOO (about 25 minutes, 12 scans):** a lens and a screw side by side; three scans each at 0.3, 0.6, 1.0 and 1.5 m, 1x, dark room, scans saved and labelled. Note the rank of the lens and the gain of both. At 1 m and 1x a 1.5 mm pinhole lens covers only about 1.3 pixels (CALCULATED), so if the zoom choice is built, repeat 1.0 m at 3x. The best distance becomes the instruction in the app.

## 4. Use the hardware

Ranked by value against effort. No feature may change what the app does on the A52s: each one asks the phone what it can do, never its name.
"Allowed" means that Android gives it to normal apps. Whether OriginOS does too must be seen on the phone.

| Rank | Feature | Write before 2 Jan? | Test on the A52s? | Before | At the Final |
|---|---|---|---|---|---|
| 1 | Step back and zoom in | Yes | Partly: digital zoom only | 3–4 h | 1–2 h |
| 2 | Larger AI model on the CPU | Exists already | Yes: text quality, not speed | 1 h | 1 h |
| 3 | Torch strength | Yes | No: the camera setting needs Android 15 | 1–2 h | 1 h |
| 4 | "Look from here" photo at 3x | Yes | Partly: digital zoom only | 2–3 h | 1–3 h |
| 5 | Two-light test with the bright screen | Yes | Yes, except manual exposure | 2 h | 1 h |
| 6 | Sharper room picture | Yes, in the `room-view` work | Yes, if it lists the size | in that plan | 1 h |
| 7 | Infrared self-check | Yes | Only that it stays hidden | 2 h | 1 h |
| 8 | 60 frames per second | Yes | Probably not: our probe notes say 30 only | 2 h | ½ h |
| 9 | A quick floor lap, with the wide camera if it works (optional) | Yes | Yes: with its main camera, and its own wide one if the app gets it | not estimated | not estimated |

**Only before 2 January if the rules allow it** (to be asked). Row 1 comes first. The pinhole test and the Round 3 gate (30 December) go before all of them.

### 1. Step back and zoom in
- **User gets:** a scan from about 1 m instead of leaning over the object.
- **Why (CALCULATED):** at 0.9 m the torch angle is about the same as on the A52s at 23 cm, and 3x keeps about 70% of the pixels. Our picture is 1280 wide, so 3x can be useful even if it is cropped from the main camera, if that camera delivers about 4000 pixels across (usual for 50 MP, to be read from the phone).
- **Needs:** a Developer choice of 1x, 2x or 3x (`src/r3/screens/camera/session.ts` and `src/app/scan.tsx` are fixed at 1); steadiness limit divided by the zoom; the real zoom and focus distance from the result saved in `noteCapture()`. Keep the 3° step at first: that angle separates a lens from a shiny curve. Try smaller steps only if views don't line up.
- **Allowed:** yes, `CONTROL_ZOOM_RATIO`. The phone chooses the lens ([docs](https://developer.android.com/reference/android/hardware/camera2/CaptureRequest#CONTROL_ZOOM_RATIO)).
- **Risk:** medium. Shake is three times larger at 3x; little torch light arrives in a lit room.
- **Test, 15 min:** best distance, lens and screw, three scans each at 1x, 2x and 3x. Keep the zoom where the lens is ranked first most often.
- **If it fails:** 1x at the best distance.

### 2. Larger AI model on the CPU
- **User gets:** possibly better explanations. The measurements still decide.
- **Why:** 12 or 16 GB should pass our 9.5 GiB limit. A Galaxy S26, one chip generation older, ran an int8 version at 41 tokens per second ([model card](https://huggingface.co/litert-community/LFM2.5-1.2B-Instruct)). Our int4 file has no phone number there. An older int4 file on that phone's CPU managed 24, and took 1.9 s to the first word after a very short prompt. So ours may be slower than 41.
- **Needs:** the 737 MB file. Before the Final: its self-test and several cards on the A52s, for text quality.
- **Allowed:** yes. **Risk:** low, because Fast stays installed.
- **Test, 15 min:** same three finds and one report on Fast and Detailed. Note time to first word, total time and how many texts pass our checks.
- **If it fails:** Fast. GPU: one try after the CPU result is saved, off for judging. NPU: no. This chip is missing from LiteRT's [released list](https://github.com/google-ai-edge/LiteRT/blob/v2.5.0/litert/vendors/qualcomm/supported_soc.csv).

### 3. Torch strength
- **User gets:** possibly more reach in a lit room and from 1 m.
- **Why (CALCULATED):** at 0.9 m only about 7% of the light arrives compared with 23 cm. In a dark room contrast stays the same and only noise falls, so expect little there.
- **Needs:** the level on torch-on frames only, in `lockAndPulse()`, also while metering; saved with the scan; never changed within a scan.
- **Allowed:** yes, `FLASH_STRENGTH_LEVEL`, if the phone reports more than one torch level ([docs](https://developer.android.com/reference/android/hardware/camera2/CaptureRequest#FLASH_STRENGTH_LEVEL)). Number of levels UNKNOWN. It needs Android 15; the A52s has 5 levels but stops at Android 14 (REPORTED, [Samsung forum](https://us.community.samsung.com/t5/A-Series-Other-Mobile/Software-Updates-no-longer-available-for-Galaxy-A52s-5G/m-p/3385901/highlight/true); check ours in Settings), so this code first runs at the Final.
- **Risk:** medium: untested code, heat, dimming, blown highlights.
- **Test, 10 min:** default against maximum, three scans each, room light on, then the torch sync test again at maximum.
- **If it fails:** the phone's default, as today.

### 4. "Look from here" photo at 3x
- **User gets:** a closer picture of a flagged spot from 1 to 3 m, for example a smoke alarm on the ceiling, and the same photo in the report.
- **Why (CALCULATED):** in a normal 12 MP still, the telephoto should show about three times more detail than the main camera from the same place. Through our small preview, both give about the same.
- **Needs:** first version: preview at 3x (`setZoom`) and the existing `previewPhoto()` in `GlintView.kt`. Second version, iQOO only: a large still. If zoom stays on the main camera, try the telephoto as a physical camera (`setPhysicalCameraId`).
- **Allowed:** zoom yes. Telephoto UNKNOWN.
- **Risk:** medium for the first version, high for the second. It is a picture for the person, **not a second verdict**; our AI does not look at pictures.
- **Test, 10 min:** printed text and a lens at 0.6, 1, 2 and 3 m, at 1x and 3x. Cover the lenses one by one to see which is used.
- **If it fails:** the crop from the main camera, and we don't call it the telephoto.

### 5. Two-light test with the bright screen
- **User gets:** a second test that does not use the torch, so the torch position does not matter.
- **Why (CALCULATED):** at 915 to 1100 nits against our estimate of 350 to 450 for the A52s (never measured), about 2 to 3 times more light reaches the object. Stay at 30 cm: further away, the two lights look closer together.
- **Needs:** rows 9 and 10 of the table in section 3. The test must pass Gate A in [TEST_PLAN.md](TEST_PLAN.md), first on the A52s, then here.
- **Allowed:** full brightness for our own window, yes. Extra HDR brightness: after the hackathon.
- **Risk:** medium. We have no recorded run of this test on a real phone.
- **Test, 15 min:** Gate A runs T0, T0b, T2 and T10.
- **If it fails:** the switch stays off and it leaves the pitch.

### 6. Sharper room picture
- **User gets:** possibly a room that is less blurry when zooming in.
- **Why (CALCULATED):** a 2560-wide frame has 31 pixels per degree instead of 15, but only sharpens the room if the phone is nearly still.
- **Needs:** the new room view (branch `room-view`, `work/roomview`). A second, larger stream chosen from the sizes the phone lists. The 1280 stream for detection stays untouched.
- **Allowed:** yes; whether the streams fit together is UNKNOWN.
- **Risk:** medium: heat, memory, and it must not slow the detection.
- **Test, 15 min:** the same room at both sizes. Compare sharpness, time to build and temperature; then repeat one lens scan.
- **If it fails:** the 1280 picture.

### 7. Infrared self-check
- **User gets:** a way to see which camera sees infrared, without a TV remote, if the test below works.
- **Why:** Infrared mode is only useful with a camera that sees infrared, and today people must find a remote first.
- **Needs:** `TRANSMIT_IR` in the module's manifest, `hasIrEmitter()`, and a slow on/off pattern so the app knows its own light. Android sends only patterns shorter than 2 seconds ([docs](https://developer.android.com/reference/android/hardware/ConsumerIrManager)). The call waits until the pattern has been sent, so it must not run on the screen's thread. Find the emitter first: then use a mirror, or test a second phone with it.
- **Allowed:** yes, a normal permission. Whether OriginOS answers our app is UNKNOWN.
- **Risk:** low for the rest of the app. The mirror may not work.
- **Test, 10 min:** first point it at the A52s in Infrared mode, then try the mirror, front and rear.
- **If it fails:** the TV remote, as today. **It does not find cameras; never present it that way.**

### 8. 60 frames per second
- **User gets:** possibly a scan that forgives a moving hand better.
- **Why (CALCULATED):** 7.5 torch pairs per second instead of 3.75, and half the movement between lit and unlit.
- **Needs:** a 60 fps range **and** a frame time of 16.7 ms or less for our picture size; exposure of 16 ms or less; changes in `baseRequest()` and `lockAndPulse()`.
- **Allowed:** yes, if the phone offers it in a normal session (UNKNOWN). Android's special 120 fps mode forces automatic exposure ([docs](https://developer.android.com/reference/android/hardware/camera2/CameraMetadata#REQUEST_AVAILABLE_CAPABILITIES_CONSTRAINED_HIGH_SPEED_VIDEO)), so we can't use it.
- **Risk:** medium: twice the frames, more heat, new torch timing.
- **Test, 10 min:** torch sync test at 60, then three lens scans at 30 and at 60.
- **If it fails:** 30.

### 9. A quick floor lap (optional, asked for on 29 December)
- **User gets:** a room picture with the real floor. Today a circle around the person was in no picture, and it gets one plain tone.
- **How:** after the normal turn the app says "Now tilt the phone down and turn once more, a bit faster". The torch stays on without blinking (a dark room would give a black floor) and the search for lenses is off, so this lap may be quicker. It can be skipped, and the finds never wait for it; the room picture may come a little later.
- **Why (CALCULATED, phone held level at 1.5 m):** the main camera of the A52s misses the floor up to about 2.1 m from the person, the iQOO's wide camera (98° high, from the REPORTED 15 mm) up to about 1.3 m. Tilted down by 40° or more, either one sees nearly to the feet. **So the lap helps on every phone; the wide camera only helps more.**
- **Needs:** pictures at a second tilt joined to the band (today it is one band of the walls), the floor of the 3D room coloured from them, and words and voice for the lap. First version: main camera. Second version: the wide camera for this lap only, with its own focal length and lens correction.
- **Speed:** not faster than the pictures stay sharp. Start with 15 seconds and measure the blur; in a dark room it has to be slower.
- **Allowed:** the main camera, yes. Whether our app gets the wide camera is UNKNOWN: read which lens was active. Both cameras at once is not planned.
- **Risk:** medium: a longer scan, heat, and a seam where floor and walls meet. **The wide camera is never used to find lenses:** too few pixels and too little light.
- **Test, 15 min:** the same room with and without the lap. Compare the floor, the seam, the time and the temperature; then repeat one lens scan.
- **If it fails:** the plain floor, as today.
- **Order:** only after scan, result, find and report work, and it counts as one of the two extra features of Decision B.

**Three scans per setting can show a clear failure, not a small gain.** If two settings look alike, keep the simpler one, and never quote these numbers as an improvement.

**Not at this Final:** ARCore, NPU, the ultrawide for detection, RAW, 120 fps, Wi-Fi distance measuring.

## 5. The 30 hours

**This table is for one phone. With three phones issue #5 and [`FINAL.md`](FINAL.md) replace it.** The start time is UNKNOWN, so hours count from the moment we hold the phone. The terms give each finalist one iQOO 16 ([terms](https://iqoobuilderscup.reskilll.com/terms)), so we may have more than one. The plan works with one: **time on the phone is what is scarce.** With a second one, run the battery test, AI and room checks on it. The A52s stays the comparison phone.

| Hours | On the iQOO | On the laptops |
|---|---|---|
| 0–1 | README steps 1 to 4. Switch on "Save scans on this phone" (off by default; without it there is no `meta.json`). Save the probe and the three `dumpsys` outputs (camera, sensors, display). Ruler from torch to lenses; cover the lenses one by one | Compare with the A52s probe. Fill in the UNKNOWNs in section 2 |
| 1–2 | **Distance test** (section 3) | Read `meta.json`: lag, boost, lens, processing |
| 2–3 | README step 5 at the best distance, then step 6 | Label the scans |
| **3** | **Decision A:** does a scan find the lens at any distance? | No: everybody works on this and nothing else |
| 3–5 | About 10 labelled scans: lens, pinhole, decoys | Tune once if needed |
| 5–6 | README steps 7 to 9; both AI models, Fast first | AI log |
| 6–9 | Features 1 and 3: zoom, then torch level | Fix what steps 5 to 9 showed |
| 9–10 | 10-scan battery and heat test | Set the default distance and zoom, change the words on screen |
| **10** | **Decision B:** what is in the demo? At most two more features | Write the list down |
| 10–16 | Feature 4, then one of 5, 6, 7 or 9 | Build, test on the A52s first |
| **16** | **Feature stop.** What does not work now is switched off | Final build |
| 16–22 | Phone charges and cools. **Sleep in turns** | Results page, slides, pitch numbers |
| 22–25 | New final APK: 3 lens scans, 3 decoys, Home and lock, room scan, report | Only fixes for broken demo steps |
| 25–28 | Demo three times with the real props. Backup video | Fill in the measured numbers |
| 28–30 | Charged, cool, battery saver off, app on the report | Nothing new |

- **If the answer to decision A is still no at hour 6:** Infrared, and two-light if it passed Gate A, become the main demo.
- **Keep a working APK at all times.** Install with `install -r`. Never uninstall: that deletes the AI model.
- The repository locks at the freeze and is checked against HackTracker ([terms](https://iqoobuilderscup.reskilll.com/terms)). Commit small and often. Our GitHub repository is public and the phone falls under an NDA: ask before pushing probe outputs or results from it.
- **No personal data on the phone:** the terms forbid it. No people in test pictures, no private accounts, and don't root or modify it.
- **Open decision (Pavan):** new features at the Final, or only settings and fixes. If features: they stop at hour 16 or at midnight on Saturday, whichever comes first.

## 6. After the hackathon

1. **Measure properly:** 30 or more lens scans, mostly pinhole, plus decoys, on both phones. One result table per phone model.
2. **Settings from measurements:** the app picks distance, zoom and torch level from what the phone reports, not from its name.
3. **Real telephoto stills** of each find, then collect labelled close-ups for a lens or not-lens picture model. Our first try had 21 lens crops, which was too few.
4. **HDR screen light** for the two-light test, and a new measurement of its reach.
5. **NPU**, once the released LiteRT and a model file support this chip.
6. **Talk to iQOO** about what only the maker can open: telephoto with the torch, torch levels, a "privacy scan" mode in the camera app. Showing how far the torch may sit from the camera would be a useful result for them.
7. **Hand the phone back clean:** it is a loan, unless iQOO agrees otherwise in writing ([terms](https://iqoobuilderscup.reskilll.com/terms)). Copy our scans if that is allowed, then delete the scans, app and model, and sign out of every account. iQOO may erase it.
