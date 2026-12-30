# GlintGuard – Build Plan (solo: Pavan)

_Written 2026-12-17. Research basis: RESEARCH.md._
**Goal 1:** qualify in Round 2 (submit by **Dec 20**) with a working app on a **Samsung Galaxy A52s 5G** and a demo video.
**Goal 2:** move the app to the **iQOO 16** at the Final (Jan 2–3, 2027).

## 0. Key decisions

| Decision | Choice | Why |
|---|---|---|
| App framework | **React Native (Expo, dev build) + one custom native Kotlin module** | React handles all the UI. Torch-synced capture needs Camera2 control (manual exposure, per-frame torch, frame metadata) that no React camera library offers. The Expo Modules API lets us write that one piece in Kotlin and use it from React as `<GlintCameraView/>` plus async functions. |
| Why not pure React or a web app | – | A browser or VisionCamera can't lock exposure, and you can't tell which frame the torch was on for. The lit-minus-unlit difference (the core of the idea) would be unreliable. |
| Vision | OpenCV (Android Maven artifact) in Kotlin. The same algorithm is prototyped first in **Python on the laptop** for fast tuning. | Python's OpenCV API mirrors Kotlin's almost 1:1, so porting is mechanical. |
| AI in R2 | **Physics score + hand-crafted shape features** (size, circularity, saturation/tint, peak sharpness) | Training a CNN in 3 days with little data is the riskiest part, and the deck's own fallback already says "ship the physics score". The MobileNetV3 CNN moves to Dec 21–25. |
| Test "hidden cameras" | A **second phone's rear camera** and a laptop/USB webcam, hidden behind a hole in a box, clock or charger shell. Decoys: screws, coins, glossy plastic, glass, LED, foil. | Uses only smartphone cameras, no modules to buy. A phone camera is a real lens + sensor, so it retroreflects like a spy cam. |
| Scope cut for R2 | Leave out the IR check, network check, screen-sweep, Room DB and NPU | Only the core optical scan earns R2 points. |

## 1. Architecture (R2 version)

```
React Native (TypeScript, Expo Router)
  Home → Frame object → Guided sweep → Analysing → Ranked result → Close-up & reasons
  expo-haptics, expo-speech (TTS), expo-sensors (gyro for UI guidance)
        │  props / events / async calls
        ▼
Native module "glint" (Kotlin, Expo Modules API)
  GlintCameraView   Camera2 preview (TextureView) + YUV ImageReader 1280×720
  CaptureController  meter → lock AE/AWB/AF (or manual ISO+shutter) → torch pulse
                     ON×3 / OFF×3 per view; label frames by FLASH_STATE + luma jump;
                     drop transition frames; quality gate (Laplacian blur, clipping)
  ViewCollector     takes a "view" each time gyro yaw changes ~4–6°; keeps 1 best
                     lit + 1 best unlit gray frame per view (RAM only)
  GlintPipeline     (OpenCV) per view: diff = lit − unlit → threshold → blobs
                     ORB + RANSAC homography view_k → view_1 (computed on UNLIT frames)
                     map blobs into view-1 coordinates → cluster into tracks
                     features: torch_gain, drift, persistence, shape → score → band
                     crops (lit/unlit) as base64 PNG for the close-up
  Baseline          brightness-only detector (top bright blobs in the lit frame)
  Debug export      saves raw scans to app storage → adb pull for offline tuning
```

Score for R2: `score = w1·norm(gain) + w2·(1 − norm(drift)) + w3·persistence + w4·shape`. Weights are tuned by hand / grid-searched on the labelled scans. Bands: **Look closer ≥ T1 · Uncertain (rescan) ≥ T2 · Probably ordinary**.

## 2. Day-by-day

### Tonight: Dec 17 (setup + de-risk the camera)
- [ ] Scaffold the Expo app (TypeScript) + local Expo module `glint`. Get a dev build running on the A52s over USB (`npx expo run:android`). No emulator: 11 GB of RAM won't handle it.
- [ ] **Capability probe screen**: dump Camera2 characteristics for the A52s rear camera: hardware level, AE/AWB lock available, MANUAL_SENSOR, ISO and exposure ranges, `FLASH_INFO_AVAILABLE`, flash strength levels, zoom ratio range, YUV sizes and fps.
- [ ] Build the hidden-camera props (second phone in a box/clock with a ~3 mm hole) and the decoy set.

### Dec 18: capture works end to end (the riskiest day)
- [ ] CaptureController: preview + YUV stream, exposure lock, torch pulse pattern, per-frame torch labelling, transition-frame rejection, quality gate.
- [ ] Gyro-based view collection, plus the "step right slowly" on-screen guide.
- [ ] Debug export of each scan (gray PNGs + JSON metadata).
- [ ] **Evening: record about 40–60 labelled scans.** 2 hidden cameras × 3 hosts × 2 distances (0.5 m, 1 m) × 2 light levels + decoy-only scans. Label lens positions by clicking on the image in a tiny Python labelling script.
- **Checkpoint:** lit − unlit difference images show the lens glint clearly. If not, switch to manual ISO/shutter and slow the pulse rate.

### Dec 19: vision pipeline + numbers
- [ ] Morning, Python (`tools/`): diff → blobs → ORB/RANSAC → tracks → features → score, plus the brightness-only baseline. An evaluation script reports hit rate, false alarms per object and too-blurry rate on held-out hosts.
- [ ] Tune the thresholds and weights.
- [ ] Afternoon: port to Kotlin `GlintPipeline` and check that on-device results match Python on the same scans. Measure scoring time (target < 1 s).
- [ ] Evening: React screens wired to real results (Result list + Close-up with lit/unlit toggle + "Why it was flagged" card).

### Dec 20: polish, evidence, submit
- [ ] Haptic + TTS cues, "Nothing flagged on this object" wording, "What to do next" sheet, privacy note.
- [ ] Final evaluation table (GlintGuard vs baseline, misses shown honestly).
- [ ] **Demo video (60–90 s)**. Hidden phone camera among decoys. A plain torch shows 10 glints, GlintGuard flags only the lens, then show the close-up, the reasons, one honest miss and the baseline-vs-ours numbers.
- [ ] README (setup, architecture, results, limits). Update the deck: tech stack → React Native + Kotlin module; add **business model** slides and **LAPD** to the prior art. Push the repo and submit on the Reskilll portal (check the exact cutoff time on the portal).

### Dec 21–25: Final prep (if shortlisted on Dec 22)
- [ ] Train MobileNetV3-Small on the glint crops (from all scans so far) → LiteRT `.tflite`, added as `p_lens` to the score. Use the GPU delegate, with the NPU (QNN) as an extra only if it works on the Gen 6 chip.
- [~] Optional "AI" upgrade: an on-device small LLM writes the evidence explanation + room summary (worth points under "Use of AI and the phone"). **In progress (2026-12-18):** LFM2.5 350M / 1.2B through LiteRT-LM 0.21.0, explanations for spot, room, Wi-Fi and report; the model only rewrites code-built facts and a template is always shown. Design and status: docs/AI.md; device tests T1–T16 in docs/TEST_PLAN.md.
- [ ] Room summary + opt-in local evidence save; network check (mDNS/SSDP/RTSP) if time allows.
- [ ] iQOO 16 adaptation checklist for finale day: run the probe screen, `CONTROL_ZOOM_RATIO = 3.0` for the periscope (fallback: crop from 50 MP), check torch strength levels, re-tune exposure, check HackTracker-friendly load (low-res processing, no frame leaks).
- [ ] Rehearse the 60-second judge demo.

## 3. R2 success bar (honest version of the deck's targets)
| Metric | Target |
|---|---|
| Lens hit rate on held-out hosts | ≥ 85% (deck target was 90%) |
| False alarms vs brightness-only | ≥ 50% fewer |
| Time to scan one object | ≤ 10 s |
| On-device scoring time | < 1 s on A52s |
| Data leaving the phone | 0 bytes (no INTERNET permission in the release build) |

## 4. Fallbacks
| If… | Then… |
|---|---|
| A52s ignores AE lock | Manual sensor: fixed ISO + exposure time, metered once with the torch off |
| Torch-per-frame labelling is unreliable | Classify lit/unlit purely by global luma (bimodal) and use slower pulses (~3 Hz) |
| Homography fails on textureless objects | Use the median optical-flow shift; ask the user to keep the object fully in the frame |
| Gyro step detection is flaky | Time-based capture: 4 views over ~4 s while the user moves |
| Expo module build issues | Plain React Native CLI + a classic native module (same Kotlin code) |

## 5. Repo layout (to create)
```
glintguard/
  app/                 Expo Router screens (TS)
  modules/glint/       Expo native module (Kotlin: camera, capture, pipeline)
  tools/               Python: label.py, pipeline.py, eval.py
  data/                pulled scans (git-ignored)
  docs/                eval results, screenshots
```

---
## Status log

### 2026-12-17 (night) — capture + pipeline working on the A52s
- **App:** Expo SDK 58 + Expo Router (`glintguard/`), native Kotlin module `modules/glint`.
  Screens: Home → Scan (frame, guided sweep, haptics + voice) → Result (rings, plain-torch comparison, test labelling) → Close-up (torch on/off crops, reasons) → Guide. Dev screens: probe, sync, parity.
- **A52s camera (probe):** LEVEL_3, manual ISO/shutter, AE/AWB lock, per-frame control (torch lag 0), torch strength 5 levels, 30 fps, zoom 1–8×, gyro.
- **Capture:** torch burst [ON×4, OFF×4], boundary frames dropped on both sides (rolling-shutter bleed shows up at the END of a run), torch-on metering, 10 ms flicker-safe exposure, gyro yaw-gated views, scans RAM-only (max 2) + optional dev export. 19 review findings fixed (open/close races, disconnect teardown, timers, leaks).
- **Pipeline:** `tools/pipeline.py` (reference) == `GlintPipeline.kt` (on device, OpenCV 4.13). Parity 8/8 synthetic; real scan 5/6 flags. **On-device analysis 280–535 ms** (target < 1 s ✓).
  Cues: torch residual vs a smooth gain model (texture cancels), dilation-tolerant to hand shake, isolation (edge highlights), size, strength, persistence over CLAHE-lit-aligned views, drift; ≥3 aligned views required for "Look closer"; NMS.
- **Synthetic:** 4/4 lenses, 0 false alarms vs 9–10 per scan for the brightness baseline.
- **First real scan (no lens, phone waved around):** false flags 107 → 6 after fixes. Needs real labelled lens data to tune further.

### Next (Dec 18)
1. Labelled data session (Pavan, ~1 h): see protocol in the chat / below.
2. `tools/pull_scans.sh && python3 -I tools/eval.py --debug` → tune thresholds on real data, hold out one host.
3. Port tuned params to Kotlin, re-run parity, then polish + demo video (Dec 19–20).

### 2026-12-18 — first labelled real scans (6 scans, 5 lenses: phone rear cameras; laptop/keyboard/charger decoys)
- Before fixes: GlintGuard 0/5 lenses (views failed to align; 2-view scans capped), baseline 3/5 with 9.2 false alarms/scan.
- Diagnosis: (1) views 4° apart shift 150–450 px; matching every view to view 0 fails in dim scenes → **chain consecutive views** (ORB 2000, blur, ratio 0.8) → 12/12 pairs align; (2) glossy **keyboard keycaps** = many tiny pinned torch-only highlights → **crowding rule** (lens has 0–1 look-alikes within 120 px, decoys median 7) + **strength** (lens peaks 123–165, min 90); (3) results list sorted by score let crowded "uncertain" spots push real lenses off the 8-spot list → sort by band then score.
- After (in-sample, tuned on these same 6 scans — not yet a held-out result):
  - Python: **5/5 lenses, 1.0 false alarm/scan vs 9.2 baseline (−89%)**
  - Phone (Kotlin): 4/5 lenses, 0.83 false alarms/scan; analysis 142–655 ms
- Capture made easier: 3° steps, steadier-hand tolerance 0.25 rad/s, 25 s limit (most test scans timed out at 2–4 views).
- Next: a fresh held-out session (new objects/rooms) to get honest numbers; lit-up rooms; second phone camera hidden in a clock/box.

### 2026-12-18 — held-out test (see docs/RESULTS.md)
- 4 new scans / 5 lenses, pipeline frozen: **GlintGuard 5/5, 2.0 FA/scan vs baseline 3/5, 9.5 FA/scan (−79%)**.
- Remaining FAs: whiteboard edge, active screen region (display flicker ≠ torch), skin highlight. Keyboard handled.
- Not tuned on these scans (kept as the honest test set). Candidate next rule: ignore spots whose brightness also
  changes between same-state frames (emissive screens/LED flicker).

### 2026-12-18 — on-device LLM explanations started (see docs/AI.md)
- Spec `docs/LLM_SPEC.md` + adversarial review `docs/LLM_CRITIQUE.md` (the review's corrections win). Work split into WP0–WP5; shared interfaces frozen.
- Models: LFM2.5 350M int8 (Fast, 403,734,528 B) and LFM2.5 1.2B Instruct int4 `_v0200` (Detailed, 737,427,456 B), downloaded once on the phone from Hugging Face, sha256-checked. CPU default, GPU experimental, no NPU claim.
- Note: the release build already has the INTERNET permission (Wi-Fi check, now also the model download), so the "no INTERNET permission" line in §3 no longer holds. Scans still never leave the phone.
- Performance numbers: TBD after device test.

### 2026-12-18 (evening) — status before the walk
Done today, all on the A52s:
- Room scan: review fixes plus Find it.
  - Find it uses the gyro heading, a ring on the live preview, and a visual lock: it matches the saved crop and turns into a blue "LOCKED ON" ring.
- Live infrared detection on the Infrared screen: rings with hold/fade, hysteresis, smoothing and stable numbers.
- On-device AI explanations (LiteRT-LM 0.21 + LFM2.5-350M on CPU):
  - Validator covers grounding, overclaims and example leaks, with template fallback; 44 tests.
  - The A52s GPU outputs only `<|pad|>` tokens, so the engine falls back to CPU automatically.
  - Warm timing: ~0.5 s load, ~4 s first token, 15–17 tok/s, 7–11 s per explanation. Report summaries pass; spot and room texts often fall back to the template.
- Dev pages (probe / sync / parity) moved to the dark kit.
- Original split-circle design kept (the redesign was rejected).
  - Icon follows the Logo.dc.html spec.
  - Splash slide animation, intro storyboard motion and welcome orbit implemented.
- Research: docs/INNOVATION.md (ranked new ideas; Dark Trigger is next).

Pending, in order:
1. Phone test with the tuning logs. `adb logcat | grep -E "GLINT_LOCK|GLINT_FIND|GLINT_IR|GlintAI"` while the user does:
   - Room scan → Find it, watching for the blue LOCKED ON ring.
   - Infrared with a TV remote, rings should not blink.
   Then tune LOCK_SCORE / LOCK_MARGIN and the IR thresholds.
2. Optional: a "Show intro again" setting.
3. Object-scan the backpack with "Save scans on this phone" on, label it, then tune the false alarms on embossed leather.
4. Dark Trigger (lights off → IR on + click, torch → IR off) for Round 2 if time allows.
5. Round 2 submission (Dec 20): demo video, README, deck update, push the repo. Pushing needs the user's own `gh auth login`: gh is logged in as a different account.

### 2026-12-19 — Lights-off test (Dark Trigger) and Two-light lens test built
- Specs with adversarial reviews: docs/DARK_TRIGGER.md (18 corrections), docs/TWO_LIGHT.md (corrections win).
- Two-light is a front-camera test: the torch is on the back and the screen on the front, so the two lights are screen
  bands (next to the punch-hole vs the bottom), with brightness held at 1.0 and pixels switched (the brightness ramp takes ~1.4 s).
- Built: ScreenLight, a shared exposure lock, DarkSession, the two-light capture path, TwoLightAnalyzer.kt (port of
  tools/twolight.py), src/lib/darkTrigger, src/lib/twolight.ts, screens dark-trigger.tsx and twolight.tsx, entries
  (Infrared → Lights-off test; Spot → Confirm with two lights), report rows, a dev Gate A capture on the sync screen.
- Code review: 3 reviewers + verifiers, 14 confirmed findings, all fixed (commit 00cebc1).
- Laptop checks: tsc clean; npm test 106 pass / 0 fail / 1 skipped (needs device traces); test_pipeline and
  test_twolight ALL OK. Mic click cue cut for Round 2.
- Not run on the phone yet. Next: docs/TEST_PLAN.md "Next on the phone" (Two-light go/no-go, then the remote tests).

### 2026-12-20 — Recorded voice prompts (ElevenLabs)
- The spoken prompts (object scan, room scan, Find it, Infrared, Wi-Fi, Two-light, Lights-off) are now 54 clips recorded
  with ElevenLabs (voice "Adil - Calm & Helpful", model eleven_v4) in `assets/voice/`, played with expo-audio.
  `src/lib/voice/phrases.ts` maps each prompt to its clip; text without a clip (counts above 6) uses the system voice.
- Prompts mix with other apps' audio and each player is released when its clip ends. expo-audio plugin set with the
  microphone, RECORD_AUDIO and background playback off; the only new permission is MODIFY_AUDIO_SETTINGS.
- Build note: Gradle/Kotlin can't build from a folder whose path contains `!` (it reads `!` as a JAR separator and
  fails with FileNotFoundException). Build from a clone at a path without `!`.
- Laptop checks: tsc clean; npm test 112 pass / 0 fail / 1 skipped; test_pipeline and test_twolight ALL OK.
  Release APK `dist/GlintGuard-1.0.0-voice.apk` (84 MB) built; all 54 clips verified inside it.
- Not heard on a phone yet: device test pending (play each scan once with music on in another app).

### 2026-12-20 — "Lights on" warning; Skip intro removed
- The intro has no "Skip intro" button now; it still advances on tap and ends after slide 5.
- Object scan, Room scan and Find it watch the phone's ambient light sensor (`expo-sensors` LightSensor) and show a
  "LIGHTS ON · Turn the room lights off" banner over the camera when the room is lit, plus one spoken warning (system
  voice; no recorded clip yet). The scan is not blocked. Logic: `src/lib/roomLight.ts` (median lux over 1.5 s; warn at
  ≥ 50 lux, clear at ≤ 25 lux), hook `src/lib/useRoomLight.ts`, banner `src/ui/LightWarning.tsx`, tests
  `tools/room-light.test.mjs`. Thresholds are first guesses, not measured: device test pending (note lux with lights on
  and off on the A52s and adjust).
- Laptop checks: tsc clean; npm test 122 pass / 0 fail / 1 skipped. Python checks not re-run (numpy/cv2 missing on
  this laptop; no Python files changed).

### 2026-12-20 — Release v1.1 (APK)
- `GlintGuard-1.1.apk` (89 MB, arm64, from `3d65c52`): voice prompts + lights-on warning. Published at
  https://github.com/ekanshvcpkg/glintguard/releases/tag/v1.1 (fork; no push access to Pavankumar07s/glintguard).
- Laptop checks: tsc clean; npm test 122 pass / 0 fail / 1 skipped. Python checks not run (numpy/cv2 missing).

### 2026-12-20 — Fix: lights-on warning never showed in a steadily lit room
- Reported: Object scan in a lit room showed no "LIGHTS ON" warning. Cause: Android's light sensor (`TYPE_LIGHT`) is
  on-change; it reports a value once and then only when it changes. `classifyLight` needs 3 readings within 1.5 s, so
  a room with steady light stayed `unknown` and the banner never appeared.
- Fix: `holdLatest()` in `src/lib/roomLight.ts` repeats the latest reading; `useRoomLight` calls it every 250 ms, so
  a steady level fills the window. Thresholds unchanged (warn ≥ 50 lux, clear ≤ 25 lux). 3 new tests.
- Laptop checks: tsc clean; npm test 125 pass / 0 fail / 1 skipped. Python checks not run (numpy/cv2 missing; no
  Python files changed). Device test pending.

### 2026-12-20 — Lights-on warning: recorded voice and design chip
- The spoken warning ("The room lights are on. Turn them off for better results.") was the only scan prompt without a
  recorded clip, so it used the system voice. Recorded it with ElevenLabs (same voice "Adil - Calm & Helpful",
  eleven_v4): `assets/voice/lights_on.mp3` (3.6 s, 44.1 kHz mono, 128 kbps like the others); now 55 clips. The line
  lives in `src/lib/roomLight.ts` (`LIGHTS_ON_SAY`) and a test checks it resolves to its clip.
- The banner (red left stripe, two lines) is replaced by the camera notice chip from `docs/design/Infrared.dc.html`:
  centred at the top, solid base, 8 dp corners, 13/18 Geist, one line, a small danger-colour dot as the only accent.
- Laptop checks: tsc clean; npm test 126 pass / 0 fail / 1 skipped. Device test pending.

### 2026-12-20 — Lights-on warning: emulator tests (Orca) + tab-switch fix
- Tested `dist/GlintGuard-1.2-lightfix.apk` on an Android 35 emulator in Orca (`nobslock_disposable_api35`; light set
  with `adb emu sensor set light <lux>`), four fresh Sonnet workers, one per test, each closed after reporting.
  Install/launch/navigation PASS; Object scan 7/7 PASS (steady 300 lux warns and holds; clears at 0; no chip at 40;
  shown during a scan; voice = recorded clip via ExoPlayer, not TTS, and not repeated inside 20 s); Room scan + design
  6/6 PASS (chip centred, 8 dp corners, kit colours; wraps cleanly at font scale 1.3).
- Found and fixed: switching Room -> Object with steady light showed no chip for 5+ s (the native sensor stays
  registered across screens, so no fresh reading). The last reading and the last-spoken time are now shared across
  screens (`seedWindow` in `src/lib/roomLight.ts`). Re-test PASS: chip on all 6 switches, no repeated voice.
- Laptop checks: tsc clean; npm test 128 pass / 0 fail / 1 skipped. Real-phone lux thresholds still untested.

### 2026-12-20 — Release v1.2 (APK)
- `GlintGuard-1.2.apk` (89 MB, arm64, from `b67ef4f`): lights-on warning fixed (steady light, tab switches), spoken
  with a recorded ElevenLabs clip, shown as the design's notice chip. Published at
  https://github.com/ekanshvcpkg/glintguard/releases/tag/v1.2 (fork; no push access to Pavankumar07s/glintguard).
- Laptop checks: tsc clean; npm test 128 pass / 0 fail / 1 skipped. Python checks not run (numpy/cv2 missing; no
  Python files changed). Device test on a real phone pending.

### 2026-12-20 — v1.2 merged and released on the main repo
- PR #1 (fork -> Pavankumar07s/glintguard) merged as `c0c62e4`; Ekansh now has push access to the main repo.
- Release v1.2 is now the latest on https://github.com/Pavankumar07s/glintguard/releases/tag/v1.2, tag `v1.2` at
  `b67ef4f` (Pavan's merged website/README commits don't touch the app). Assets: `GlintGuard-1.2.apk`, and the same file as
  `GlintGuard-round2.apk`, because the live site (gh-pages) links to `releases/latest/download/GlintGuard-round2.apk`.
  Checked: that link now redirects to v1.2.
- Not changed: the live site's text still says "79 MB · v1.0" (the APK is 89 MB). gh-pages was left alone; update it
  when the website is next deployed.

### 2026-12-20 — Find it: blue LOCKED ON ring stays on the object
- Problem: the blue ring trailed the object (a match ~5×/s, describing an older frame, then moved only halfway
  and held 0.8 s). Now each match is stored as a world direction using the orientation when its frame was taken,
  and drawn with the latest orientation (~20×/s). New `src/lib/findRing.ts` (shared with the red gyro ring),
  tests `tools/find-ring.test.mjs` (9).
- `TargetLock.kt`: sub-pixel peak (parabola), scales 0.8/0.9/1.0/1.12/1.25 (was 3); matches at most every 120 ms
  (was 180 ms).
- Laptop checks: tsc clean; npm test 137 pass / 0 fail / 1 skipped. Python checks not run (numpy/cv2 missing; no
  Python files changed). Release build OK.
- Emulator (one fresh Sonnet worker, closed after reporting): launch, room scan flow, object scan PASS, no crashes.
  Find it BLOCKED on the emulator (no torch, so no spots). **Device test pending.**
- Released as v1.3 (https://github.com/Pavankumar07s/glintguard/releases/tag/v1.3, `GlintGuard-1.3.apk`, from
  `197a198`), deliberately **not marked latest**: the website's download button
  (`releases/latest/download/GlintGuard-round2.apk`) keeps serving the checked v1.2. After a passing phone test:
  `gh release edit v1.3 --latest` and upload the same APK as `GlintGuard-round2.apk`.

### 2026-12-27 — Top 15; the Final moved to Jan 2–3, 2027
- Pavan's laptop is in sync with master at `75ecb43`. Checks there: tsc clean; npm test 137 pass / 0 fail / 1 skipped;
  test_pipeline and test_twolight ALL OK. No release build was made on that laptop.
- `npm install` fails with ERESOLVE (react-dom 19.3.1 against react 19.3.0); `npm install --legacy-peer-deps` works.
- v1.3 (`GlintGuard-1.3.apk`) installed on the A52s over the Dec 19 build. Device tests still pending: voice prompts,
  lights-on warning, Find it ring, Two-light Gate A, Lights-off D0–D9.

### 2026-12-27 (evening) — v1.4.1 on the A52s; Round 3 screens in progress
- **Final fixes (branch `final-fixes`, v1.4.1, installed on the A52s):** torch lag is measured on every phone
  (`TorchLag.kt`), the camera closes in the background and recovers after errors, object scans stay at 1x, scans record
  what the phone did (lag, boost, lens, processing), one voice at a time, and prompts play when the phone is on silent.
- **Checked on the A52s:** lag 0 in the sync test and in the object and room scans; camera back after Home and after lock; no crashes.
  Metered boost was 100 in both saved scans, so the "locked frames too dark" risk did not show there.
- **Voice bug (since v1.1):** expo-audio skipped every recorded prompt on a silent phone because `playsInSilentMode`
  was not passed. Confirmed on the phone: prompts started once the ringer was on. To check on v1.4.1: voice on silent.
- **Heat:** after about 7 minutes of testing on USB power the phone reported thermal status 3 and the AI text was
  skipped. Plan demos with a cool, unplugged phone.
- **Round 3 (branch `round3-ui`):** foundation done and its Kotlin compiles; the main path screens are being written.
  Nothing of Round 3 has run on a phone yet. It will be tested as a separate app, "GlintGuard R3".
- **Next:** 1) voice on silent; 2) merge `final-fixes` into `master`; 3) build GlintGuard R3 and test the main path;
  4) pinhole test, by 30 Dec (6 scans with a hidden lens, 6 without, labelled); 5) the remaining Round 3 screens.

### 2026-12-28, 07:55: Round 3 complete in code, version 7 on the phone, new website started

- **Round 3 (`round3-ui`):** all remaining parts written, reviewed and fixed (5 findings; the worst: back closed the app on Android 13
  to 15). 457 tests pass and tsc is clean. Versions 5 to 7 were built and installed as "GlintGuard R3" on the A52s, with no crash so far.
- **New icon and splash:** the Round 3 logo in green on Night.
- **From phone tests:** a full circle now counts as done, at most 5 "not sure" marks, marks stay on the picture, the same buttons in every
  find. Dark shows the live camera with a ring on each glow (white, then amber once steady) in place of the design's black page, and its
  photos have a ring too. **The live rings were not yet tried on a phone.**
- **A page-by-page check over adb** was cut short because the phone was in use: most of the new pages are still untested.
- **Known:** in a room that isn't fully dark, Dark may mark a reflection (two of three sweeps in a dim room did). Always "Not sure".
- **Idle load:** 5 to 17% of one core on a still page. Not the motion sensor (same with it off). React Native's animation tick is part of it.
- **Website v2:** opening and walk scenes done; how, scan, room, try, features and found being built; then results, questions, end, review.
- **Next:** see `docs/HANDOFF.md`, section 0.

### 2026-12-28, 18:45: version 8 failed its test, version 9 in work

- **Version 8 on the A52s:** webcam not found, room picture fell back to the old blurry view ("no band: seams 59 px", limit 20), always
  three rounds, up to 77 spots of which the list showed 12. The phone reached thermal level 3, so the AI explanations were skipped.
- **Recorder:** with "Save scans on this phone" on, each room sweep keeps its raw pictures, so rules can be tested on the laptop.
- **What a real sweep showed:** the webcam lens shines back red inside a dark ring, while most false marks are white shine. The old
  detector looked at brightness only.
- **Rounds as needed** (`src/r3/scan/plan.ts`): one full turn, then at most three more places, only for parts that were missed, hidden or
  too far for the torch. The next place can be shown while the picture is still being made. 544 tests: 543 pass, 1 skipped.
- **3D viewer** (`RoomMesh.kt`): the picture on a surface with the room's real shape. Tested on made-up rooms on the laptop only.
- **In work:** distance map and layout, detector port, tests on public pictures of real rooms, website.
- **Not run on a phone yet:** all of version 9.

### 2026-12-29: updates of the app, written, not run on a phone yet

- **What:** once a day the app reads `update.json` of the latest GitHub release, downloads a newer APK on Wi-Fi, checks it (size, SHA-256,
  package, higher versionCode, minSdk, the pinned release certificate) and installs it when "Update now" is pressed. "Install by itself"
  (off) does it after 10 minutes in the background, Android 12 and later. Rules: `src/r3/update`, phone side: `AppUpdate.kt`.
- **Not set up yet:** without the release certificate in `AppUpdate.kt` it does nothing. `tools/release.sh` makes the key, pins it, and signs
  with a hand-over from the old public debug key, so that people with older versions keep their data. Tried with throwaway keys only.
- **Checked again in the code and repaired:** Android's question may stay open as long as it takes, nothing installs while a panel is open, an AI
  download goes first, and `tools/release.sh` ran through with a full-size APK and a throwaway key.
- **Device test pending:** the update itself, on the A52s and on the iQOO 16.
- **Repaired, 29 Dec 11:09:** Android refused 2.0.0 over v1.4.1 (`INSTALL_FAILED_DUPLICATE_PERMISSION`). The hand-over took the "permission" right
  from the old key, and AndroidX declares a permission in the app's name in both versions. `tools/release.sh` now leaves that right, checks it, and a
  test holds it. Signed again, 2.0.0 went over v1.4.1 on the A52s (Android 14) with adb. Not tried: other Android versions, the updater itself.

### 2026-12-29: what the app has to say, written, not built and not run on a phone yet

- **Before the first scan**, once: the torch blinks about 4 times a second, and what else to know. "Look without the light" leads to a list for
  the eyes. Before the first Wi-Fi check, once: what it asks. Both texts have a version in `src/r3/data/copyLegal.ts`: raise it when they change.
- **"Nothing found"** is grey everywhere, with what that does not mean and "Check by hand". Reports say what they are, "not confirmed" until the
  person confirms, and with which app and phone they were made. The message to show says "I think there is".
- **India's women's helpline is 181.** Every number has its official page beside it in `copy.ts`.
- **In files that others read** (the PDF, the export) a confirmed camera is "Marked as a camera by the guest". The end of a scan has no tick.
- **Old links** such as `glintguard://scan`, `room`, `wifi`, `twolight` and `intro` open the Round 3 pages while Round 3 is on.
- **Settings:** Privacy, Terms and limits, Open source licences. The list of licences is made by `node tools/licences.mjs [folder of the release
  build]` after a release build: run it again whenever a dependency changes. `CONTACT` in `copyLegal.ts` is empty until Pavan decides.
- **Open:** native speakers for the Hindi, Portuguese, Spanish and French message. Rules kept by `tools/r3-legal.test.mjs`.

### 2026-12-29, night: everything for the next test version is in (device test pending)

- **"Take me there"** recognises the room picture again while you walk (`SceneLock.kt`, twin `tools/scene_lock.py`). The tight ring and "There"
  come only when the place itself was recognised. Until then: a wide dashed circle and "It's about here". Laptop, two real sweeps of one room:
  57 of 72 and 61 of 69 frames recognised, at most 1.4 degrees off. In made-up rooms wrong sure answers are rare, not gone (7 of 145).
- **Webcam** 7th -> 3rd place in the recording of 28 Dec 22:45, 1st in the other. **Room:** no black, square walls. **Hot phone:** shape comes later.
- **Safety and honest words:** card before the first scan, grey empty results, "not confirmed" in the report, a question before the Wi-Fi check,
  licences, privacy and terms (a draft; a lawyer has to read them; `CONTACT` in `copyLegal.ts` is empty).
- **Next:** build, install as the test app, rebuild both kept sweeps, look at time and memory of the recognition (`GLINT_SCENE`, `lockMs`).

### 2026-12-29 (morning) — version 9, build 6: the ring sits on the thing
- **Why it was off:** a mark was placed from the view that saw the find best, but the room picture shows each place from one view, often another. The hand
  moves between the two, so near things shift: the real webcam lay 3.7 degrees beside its ring.
- **Now:** the mark is placed in the view the picture shows there: from what the detector saw in it, else by matching a small piece (`RoomPlace.kt`).
  Laptop: 63 of 65 pairs of sightings in three real scans were matched for sure, none of them more than 12 px off. Phone: 0.9 s for 20 marks,
  and the webcam's ring is on its lens. When nothing matches, the old place stays.
- **Photo of a find:** the torch on/off line rested on the thing itself. It now rests beside it, with a ring on the thing.

### 2026-12-29 (midday): four faults of the first 2.0.0 scan repaired (device test pending)
- **Order:** three clear lens-like views now also give "look closer" (`LENS_LIKE` 1.0, `LENS_VIEWS` 3 in `room.py` and `RoomProcessor.kt`).
  The webcam is 1st, with one mark, in all four kept recordings, replayed 10 times each on the laptop (it was 1st, 3rd, 3rd and 4th).
- **Double mark:** sightings that are surely a lens are joined first. Two points clearly apart in one view stay two things.
- **Close-up:** a lens in its dark barrel is found, only in the close-up (`pipeline.py`, `GlintPipeline.kt`, new `tools/test_closeup.py`).
  The three close-ups of the webcam all find it. When only something outside the corners shines, the app says "not inside the corners".
- **Photo and report:** an unclear close-up no longer replaces a good one, and a later close-up says so in the sheet.
- **Labelled scans** (used for tuning, so not a fair test): 9 of 10 lenses, 1.50 false alarms per scan. It was "10 of 10" while one mark could count for two lenses; that count is corrected (`tools/eval.py`).
- **Limits:** the evidence is one webcam in one room. Two lenses 7 to 9 cm apart can still share one mark (36 of 60 drawn scenes, 33 before).
- **Next:** a full scan with this build, a close-up of the webcam, then the same with a second phone as the camera.

### 2026-12-29 (evening): small room pictures without the black gap; lens memory as a laptop tool (device test pending)
- **Small room pictures** (Places, lists, report): one frame of the closed 3D room, drawn off the screen (`RoomSmall.kt`). Before, the part of the floor
  that no picture saw was black and the upper edge was wavy. If the graphics chip fails, a plain box with straight walls is drawn and the real one is
  tried again, three times at most. Rooms that are stored get a new picture once, in the background, never while a camera is open.
- **A sweep of only part of the circle:** the unseen part was drawn as black furniture, also in the opened room from above. Now nothing is put there, and
  the plain floor and walls show. In four such sweeps on the laptop 10 to 17% of the room was black, now none.
- **Report:** the dot of a find uses the place that was worked out for that picture. No place, no dot.
- **Lens memory** (`tools/lens_memory.py`, `add_examples.py`, `lens_eval.py`): stores a thing from a few pictures without training, and can forget it.
  Not in the app. With Google's ready-made model all 11 lens spots of our own scans pass with their own day held out, with our own network 9; that can be
  chance, so the ready-made one stays. **Not shown:** that it learns a kind of lens it did not know, or finds one that the rules missed.
- **Close-ups** now store their focal length, which that tool needs.
- **Limits:** nothing of this ran on a phone yet. A room without distances keeps a plain round patch on its floor.
- **Next:** install, look at Places and at the log tag `GlintSmall`, then one new scan. After that the quick floor lap (`docs/IQOO16.md`, feature 9).

### 2026-12-29 (night): the find is on the room picture, a calmer floor
- **Seen on the phone with commit 9e67eec:** the Places pictures are right, but the report of the webcam had no orange dot, and the floor was wine red.
- **Dot:** the picture was always taken from one side, which can cut away the wall with the find. It now turns to the most important open find. A report
  about another find makes its own picture while it is open. A find on the ceiling has its dot at the cut, straight below. No dot only when no side shows it.
- **Floor:** the unseen part took the colour of a blanket. Only real floor counts now; with too little of it a calm middle tone. Mean colour distance to the
  floor that was really seen, laptop, 19 full turns: 8.4 before, 5.6 now; 226 part turns: 10.3 and 7.1, of which 24 got more than 1 worse.
- **Seen on the A52s, 22:31:** the report of the webcam has its dot on the bag with the webcam, the floor is grey, both stored rooms were drawn again in
  0.5 to 0.6 s each. Not tried yet: a new scan with this build, the PDF, a report about another find.
- **Limits:** the recording used for the measurement is a stand-in on the laptop. A floor that really is red and is measured too high turns grey.

### 2026-12-30 (night): the real floor in the 3D room, and a lens on a white wall (device test pending)
- **First real floor lap on the A52s (01:17):** asked 0.7 s after the turn, 18 of 18 parts, 28 s, 33 MB, nothing lost. Before that the app did not ask,
  because the phone was at heat 3 after the turn; the limit is 4 now.
- **From the lap to the floor** (`FloorPano.kt`, `RoomFloor.kt`, Python twin `tools/floorpano.py`): the phone joins the pictures after the scan, checks them
  and lays the floor into the room, also into one that is open. In a room with a real floor you can look down to 72 degrees. The result panel says
  whether the floor is being made, is ready, or did not fit together. "Build again" on a kept sweep makes it too.
- **Measured on the laptop:** 34 of 34 made-up tile and wood laps with normal sensor error are shown and right. All 23 hotel laps with a rug and a chair near
  the feet are refused. Of 15 shown laps with raised error 7 are wrong by the truth. The real lap passes with 11.4 mm (limit 12); with a little noise added an
  earlier version refused 6 of 12 copies.
- **Drawn, not only measured:** tile joints are drawn 3 times as dark as the camera saw them, because its noise filter wipes thin lines away. Where they lie
  is measured. What no camera saw is a plain tone.
- **Ranking:** a dark disc whose edge is there in all 16 directions needs a smaller step now. The webcam goes from 5th to 1st in the 01:16 scan, the other six
  rooms with a known truth stay as they are, 240 public sweeps: 7 better, 0 worse. The limit was chosen on the same scan that it repairs.
- **On the A52s since 06:05 (commit 8b4ddd3):** it starts, no crash. The phone was locked, so the floor itself is not tried there yet.
- **Next:** "Build again" on the kept sweep of 01:16, note the time and the "Floor:" line; then a new scan with the lap; then a scan with another camera.

### 30 December 2026, midday: the inside view is real photos now

- **Why:** Pavan saw the floor of last night (06:31 on the A52s: shown for the rebuilt room, 16 s, 6 mm steps; refused for the stored one, "band") and did
  not accept the look: a drawn edge between wall and floor, smeared furniture. So the flat floor is no longer the way for the view from inside.
- **What:** a photo sphere from both turns. The level turn is put together again out of 11 whole photos, the floor photos are solved with it, bent softly,
  cut where they agree and evened in light. Written in Python first (two attempts, a judge, a critic, a last repair), then ported (`Sphere*.kt`).
- **Checked:** laptop, Kotlin against Python: mean difference about 1 of 255 between +16 and -40 degrees, 3 below that. tsc, 716 app tests, all ten
  `tools/test_*.py`. On the A52s: 63 s, stored 1.8 MB, seen all round.
- **Found in review and repaired:** a native crash in OpenCV's optical flow when the work is stopped before its first run; a damaged new part no longer
  costs the whole sharp room; pictures that arrive while another screen is in front are kept.
- **Open:** a new scan with the lap; another room; the phone moved by hand; rooms without a lap in portrait full screen; the view from above.

### 2026-12-30, afternoon: build 11, floor photos are kept, no lag in the floor turn, a new room from above
- **Found in the scan of 14:25:** the floor was there from above but not from inside. The inside view was made last, from photos in memory; the app was left and the phone restarted 2 minutes
  after the scan. Now: inside view first, then the room from above, photos kept encrypted on the phone until both are done, resumed by itself, 3 tries at most (`LapKeep.kt`, `RoomFloor.kt`).
- **Lag in the first seconds of the floor turn:** in the log of 01:17 the distance model ran beside the lap; one frame took 985 ms, 31 frames were skipped. The model now starts when the lap is over.
- **Room from above from the photos** (`SpaceFar`, `SpaceRoom`, `SpaceThings`, `SpaceMesh`, `SpaceDraw`, `SpaceRun`), also in the small pictures. It turns all the way round.
- **Checked on the laptop:** whole module compiles, tsc, npm test (721 pass, 1 skipped), test_floor, test_roomview, test_closeup, test_pipeline, test_twolight; whole chain on the recording of 01:16
  (inside view and room from above stored); all ways through `RoomFloor` with stand-ins for Android (closed app, new sweep, deleted room, full disk, damaged photos, camera, short memory).
- **Not done:** device test; other rooms; the second half of the making is not faster yet.
- **Seen on the A52s with build 11 (16:45 to 16:55), both kept sweeps built again:** the inside view with its floor is in the room of 14:25 now, and both rooms have the new room from above. No crash.
  Alone on the phone: inside view 46.9 s (was 63), room from above 9.2 s, app memory at most 611 MB. The webcam is 1st and confirmed in the scan of 14:25.
- **Fault found:** in the room of 14:25 the wall behind the bed stands about 1 m too far back (its lower edge is hidden by the bed), so a band of wall lies on the floor. Being repaired.
- **Fault of the developer page:** the link `?build=` starts the work twice when the app was closed before. Only for us, but it doubles time and memory.
- **Still to test:** a new scan with build 11 (no lag in the floor turn; the floor comes after closing the app).

**30 December 2026, evening. A new scan on the phone; build 12; `master` is up to date; the Final is split into lanes.**
- **New scan with build 11 (17:30, A52s):** no lag: 1053 screen frames in the floor turn, none late, worst 29 ms. 18 of 18 parts. The result came 24.5 s after the turn, the floor and the room from above
  by themselves, 2 min 37 s after it. 40 s of that because opening the camera threw the finished part away. Camera confirmed.
- **Build 12** (built on the laptop, device test pending):
  - The wall behind the bed: a skirting counts only with floor colour in front of it, every wall is checked against its own solved points, wall-coloured patches no longer lie on the floor, thin legs and
    their table top count as one thing. Three recordings of one room are right now. 172 spoiled copies: 102 right, 4 wrong, 66 refused (build 11: 44, 72, 56).
  - A stop costs only the step it was in, and the line shows a percentage (ROOMVIEW.md 5.15).
  - Second half of the speed work: 28 % less time in that half on the laptop with 3 threads, the same picture to the eye.
  - Repairs of two reviews: a lap left late lost the room picture; two big jobs at once; the lowest free memory; a new scan goes before a kept room.
- **Build 13** (build 12 plus this, device test pending; 12 was never installed): the hole in the bed cover is closed (`SpaceThings.seams`), and a second choice of walls counts when the points prove it: 25 of 27
  laptop solves get the room from above, 23 before. In 1072 spoiled copies 54 more right rooms and 2 more wrong ones.
- **Known:** the 2 other solves keep the older view; some solves that pass have one wall 11 to 25 % out; the curtain wall is up to 20 % too near. All tests are of one room.
- **The Final:** `docs/FINAL.md`, issues and board: three lanes, three phones expected, "let's start the work of my lane".

**30 December 2026, 23:30. Build 13 on the phone, a new scan, and what it broke; build 14.**
- **Build 13, seen on the A52s:** the three kept rooms are right (hidden wall, bed cover, floor inside and from above). Inside view 43 s, room from above 10 s. Closed with the back swipe in the middle, it still
  finished (103 s).
- **New scan at 22:57:** floor turn 18 of 18, 987 screen frames, none late. But the room got **no floor and no room from above**: one floor photo was blurred and rightly left out, and the painter still asked for its
  light map (`SpherePaint.chart`, `glare(k)!!`). In every sweep before that all 18 photos were used, so it never showed. Repaired in build 14, device test pending.
- **Infrared (Pavan):** the mode is called "Infrared" now, not "Dark", and uses the back camera, so that the person sees the screen. The front camera is only offered when the back one did not see the remote. The
  lights-off test starts with the back camera too; two-light needs the front one, because its light is the screen.

**31 December 2026, 00:45. Build 14 seen on the phone, two faults of the finding itself, build 15.**
- **Build 14 on the A52s:** the room of 30 Dec 22:57 was made again with its floor in 49 s. Its view from above is still refused: the walls do not fit the floor there. Merged into `master` (pull request 37).
- **A hidden phone was missed** in the kitchen sweep: seen, but about place 30, and the list holds 20. The likeness to a lens was the median over the views, and most views had hit the flash or the rim beside the lens. Now
  a point in a dark round disc counts by its third best view, and every bright point near is tested for the disc. Replayed on the laptop: the phone is 1st, and the camera stays 1st in the other 11 sweeps with one; false
  "look closer" marks not more in any sweep. One home, mostly one webcam: no detection rate.
- **Infrared failed in a fully dark room:** the camera turns itself up to about ISO 3500 there, a small light blooms, and the detector refused everything wider than about 10 px. It also began to count again after every gap of a pulsing
  light, and white reflections counted like purple light. All three repaired, checked on the recording of the test and on drawn frames. Open: violet lamps and violet text can still get a ring; exposure stays automatic.
- **Close-ups on a patterned cloth said nothing:** the limit for a bright point rose with the pattern of the cloth. A second look now takes points from the lowest allowed level when they sit in a dark round disc. One of the three close-ups of
  30 Dec now finds the webcam lens (0.98), the other two still don't; no other of the 36 close-ups changed.
- **Google's ready-made model** had the true lens first in 8 of 9 sweeps, the kitchen among them. Built for the app (`LensMemory.kt`, not in the repository), then left out: with the new order it found nothing more, it would add
  a wait of some seconds after each sweep, and it never ran on a phone. To be taken up again when the rules miss a lens that it sees.
- **Build 15 on the A52s (01:00), in `master`:** opens, the kitchen has its real floor from inside. Infrared: the purple light on the monitor that got no ring before gets one at once and keeps it, also at ISO 3400; 4 to 19 ms a look.
- **Device test pending:** a new kitchen sweep with the hidden phone; infrared across a room and with a remote.

**31 December 2026, 03:20. The room picture repaired: whole floor, no smears, the find in the picture; build 16.**
- **New bedroom scan (01:05, build 15):** the hidden webcam on the pillow was 1st with 0.95 and confirmed by a close-up. But the room picture was poor: a blurred disc under the feet, a red cloud on the wall, and the webcam itself was missing
  in the picture. Causes and repairs: `docs/ROOMVIEW.md` 5.16.
- **The phone was held too flat** in the floor turn (44 to 52 degrees down), and the app accepted it from 42. Now it asks for the angle that leaves no hole, worked out from the lens (56 on the A52s), and a guide on the screen shows the phone from the side
  with the angle to reach.
- **Each of the three repairs** was made by one agent and checked by a second one on five recordings, with spoiled copies too. The second found and repaired eight faults of the first.
- **Known:** the left side of the sofa ends in a straight edge; things from above are ragged from the side and behind; the kitchen still gets no room from above.
- **Build 16 on the A52s (04:41):** both kept rooms made again: whole floor, no cloud, the webcam in its circle (inside view 48 and 50 s, room from above 11 s; the kitchen still has none). Pavan: the rooms look good.
- **Two new scans got no floor (04:49, 05:11).** In the first a phone call came up in the second the floor turn began. In the second the turn ran, first photo at 59.7 degrees, and one tap on the big button ended it: there it meant Skip.
  Build 17: a ring instead of the button, Skip needs two taps, and an interrupted floor turn says so. For a demo: airplane mode, or a call takes the screen.
- **Build 17 on the A52s (05:20), in `master`:** the first floor turn with the guide: 18 of 18 photos, held 59 to 64 degrees down, 27 s from the first to the last photo, 2 of 1322 screen frames late. The plain patch under the feet is 6.5 degrees (made again on the laptop), 18 in the scan of the night. Pavan: "looking good".
- **Open from this scan:** the view from above was refused ("skirting"; on the laptop "corner"), the same room was accepted in other scans, so it shows the older view. And the webcam was 2nd (0.91) behind the bright buckle of a backpack (0.93); in the two scans before it was 1st.
