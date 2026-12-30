# Dark Trigger ("Lights-off test"): spec

Status: spec for Round 2 (2026-12-19), INNOVATION.md idea #1. Shown to users as the **Lights-off test**. "Dark Trigger"
is the name used in the pitch and the code.
Builds on `IrDetector.kt`, the `GlintCamera` torch request path and the Infrared screen. The pure decision logic lives in
TypeScript (`src/lib/darkTrigger/`) and is unit-tested with Node. No Python or Kotlin port is needed.

Priorities: **P0** = needed for Round 2. **P1** = do if P0 passes the device tests. **P2** = cut first, moves to "Later (Final)".

Facts checked on the A52s (read-only `dumpsys`, 2026-12-19):

| Item | Rear camera (id 0) | Front camera (id 1) |
|---|---|---|
| Hardware level | LEVEL_3, MANUAL_SENSOR | LIMITED, **no MANUAL_SENSOR** capability |
| AE modes / AE lock | OFF, ON, ... / yes | **OFF, ON** / yes (AWB lock yes) |
| Manual request keys | yes | `sensor.exposureTime`, `sensitivity`, `frameDuration` **are listed** in availableRequestKeys |
| Sync latency | PER_FRAME_CONTROL | PER_FRAME_CONTROL |
| `SENSOR_INFO_TIMESTAMP_SOURCE` | **REALTIME** | **REALTIME** |
| Flash | yes, 5 strength levels | no |
| Other | ISO / exposure range known | ISO 37–3627, exposure 0.1–279 ms, fixed focus, orientation 270 |

- Light sensor: `stk_stk31610` (`android.sensor.light`). **(per review 10)** It is `on-change` with `minDelay=0`, not a
  200 ms sensor: the event log shows an event about every 160 ms, with values smoothed over about 0.8 s. There are also
  Samsung `light_ir` ("WideIR ALS") and `light_cct`.
- Display: window brightness 1.0 is about 420 nits (from `mNitsToBrightnessSpline`). HBM goes to 800 nits but apps
  can't use it. **(per review 2)** `dumpsys display` shows `mBrightnessRampFastIncrease=0.7058823` (per second, full range ≈
  1.4 s), so a brightness change is not instant.
- **(per review 11)** `android.request.pipelineMaxDepth` = 8 on both cameras.

---

## 1. Goal and honest claim

Goal: get a night-vision camera to give itself away. The user turns the room lights off. Then the phone switches its own
light (the rear torch, or a white screen when the front camera is used) on and off twice, on a schedule with some random
jitter. During the dark gaps the app watches the live infrared detector. A night-vision camera turns its IR LEDs on when
it is dark, off when our light hits it, and on again a few seconds after our light goes off. A TV remote, an IR lamp or a
glossy reflection does not follow the schedule. The result reports **what followed our light and with what timing**.

- **The result screen may say:**
  - "It reacted to our light" (only for band `reacted`)
  - "It may have reacted"
  - "Infrared stayed on"
  - "No infrared light seen"
  - "Can't tell"
  - Measured numbers only: delays in seconds to 0.1 s, how many times it came back after our light, and how much our
    light raised the scene brightness. (The click line moved to Later, per review 9.)
- **It may never say:**
  - "camera found / confirmed / detected", "recording", "safe", "no camera", "definitely", "certain", "proof"
  - any number that was not measured in this run
- **Every result carries the caption:** "A reaction is a strong sign, not proof: photocell night lights react the same
  way. No reaction does not mean there is no camera."
- **Docs and pitch:** until a real night-vision camera has been tested, the claim is "the timing logic is tested on
  simulated cameras and a hand-timed IR remote; not yet tried on a real night-vision camera" (§8, per review 17). Never
  "detects night-vision cameras", never "validated". A false-reaction rate may only be quoted together with the
  random-press models it was measured on.

## 2. Physics, why it separates a camera from look-alikes, failure cases

**What a typical night-vision camera does:**
- A photoresistor (or the image sensor's own brightness) decides between day and night.
- **Getting dark:** after a delay it turns on 850 nm (faint red glow) or 940 nm (invisible) IR LEDs. It also moves the
  IR-cut filter with a small solenoid, which makes an audible click at close range.
- **Getting bright:** it switches back. Firmware adds a delay and hysteresis of a few seconds so headlights don't make it
  flap.
- So the sequence we can provoke is: lights off → IR on after d₁; our light on → IR off within d₂; our light off → IR on
  again after d₁ (the same dark-to-night delay, so the delays should agree across cycles).

**Why IR is only judged in the dark gaps:**
- While our light is on, the phone camera is flooded. With exposure locked for the dark, the frame saturates around the
  target, and the torch also creates glints that look like white points to `IrDetector`.
- So the decision only uses the *dark windows*: right after our light goes off, before the camera has had time to go
  back to night mode.
- A camera that reacted shows **no IR for d₁, then IR**. Anything that did not react shows IR immediately, or nothing.

**Light reaching the camera (estimates, not measured):**
- **Torch:** a phone torch is roughly 30–60 cd on axis, so about 30–60 lux at 1 m and 8–15 lux at 2 m.
- **White screen:** about 420 nits × about 0.0105 m² of screen ≈ 4.4 cd, so about 4 lux at 1 m and about 18 lux at
  0.5 m.
- Cheap day/night switches are commonly set at a few to about 20 lux. **So the torch is the default; screen mode needs
  0.3–0.7 m.**
- **(per review 6)** The switch back to day usually needs *more* light than the switch to night: there is level
  hysteresis as well as a delay, and the camera's own IR also lights its sensor. So the light needed is unknown, and our
  2 m estimate (8–15 lux) may already be too weak. The copy says "about 1 m" for the torch and "30–50 cm" for the screen.
  These are estimates, not measured.
- **(per review 6)** Many cheap Wi-Fi cameras have no photoresistor and decide day or night from their own picture. Our
  light reaches such a camera as a small bright point in its view and barely changes its picture, so it may not switch
  at all. That is listed as failure case 8.
- The app measures how much our light raised the scene brightness and shows it ("Our light reached it: 9 → 142"). That
  number is the honest stand-in for "did the camera's sensor see our light".

**How each look-alike behaves:**

| Thing | Behaviour under the schedule | Result |
|---|---|---|
| Night-vision camera, LDR switch, delays in range | off in the first ≥0.5 s of each dark gap, then on and stays on | `reacted` |
| TV remote held down the whole time | on from the first dark frame of every gap | `steady` |
| TV remote pressed at random | rarely lines up three times with consistent delays | `steady`, `inconclusive`, at most `possible`. Monte-Carlo test: ≤1% `reacted` and ≤10% `possible` over three press models (per review 1; the original rule gave 3–6% `reacted`) |
| TV remote **timed by hand** (press after dark, release when the light comes on) | follows the schedule | `reacted`, **by design**: a hand reacted. This is how the logic is tested without a camera (§8) |
| IR lamp / illuminator with no photocell, smart-device IR, robot-vacuum beacon | steady or blinking | `steady` / can't tell (`mixed`) |
| Glossy decoys (screws, keycaps, glasses, phone lenses) | only bright while our light is on; dark windows show nothing | `none` |
| Photocell night light, dusk-to-dawn lamp | **reacts the same way** | Usually removed by `IrDetector`'s tint filter (warm/coloured → null) and size limit (`POINT_AREA`: a light without a purple edge must be a point; a purple one may be up to `MAX_SIDE` wide). A small white one can score `reacted`; the result caption says so |
| Auto-dimming TV / monitor / clock display | large area or coloured → filtered; small white segments could pass | failure case (rare) |

**Known failure cases (listed in the doc, not hidden):**
1. **940 nm LEDs:** the phone camera may barely see them, so the result is `none`. (The click cue that could hint moved to Later, per review 9.)
2. **Day switch slower than our light (> 7–8.5 s):** IR is still on at the first dark frame → `steady`. The copy says
   "may not have seen our light: move closer and run it again".
3. **Night delay > 12 s** (the longest dark window): IR not seen coming back → `none`. D1 waits the full 12 s when
   nothing has come on yet (per review 14).
4. Cameras with night mode forced on (steady) or off (`none`), and "colour night vision" cameras that use white LEDs
   (these can score `reacted`, which is fair).
5. **The camera's light sensor faces away from us or is shaded:** no reaction.
6. **The phone moves** (sites jump) → `inconclusive`. **The room is not dark** (daylight, a lamp near the target) → the
   test waits for darkness, then stops with "not dark enough".
7. **Rear camera:** its IR-cut filter may hide weak IR → use screen mode with the front camera (decided by device test
   D0).
8. **(per review 6)** **Cameras that switch day/night from their own picture** (no photoresistor) may not react to a light
   held at them → `steady` or `none`. This is probably common in cheap Wi-Fi cameras (not measured).
9. **(per review 1)** **The room was already dark at Start:** the lights-off delay can't be measured, so the best band
   is `possible`. The copy asks the user to start with the lights on.

## 3. User flow

**Entry point:**
- On the Infrared screen (`src/app/infrared.tsx`), the bottom controls row becomes
  `[Room report] [PrimaryButton "Lights-off test" style={{flex:1, marginHorizontal:12}}] [Use front/rear camera]`.
- The old centre caption ("Front camera sees infrared best." / "Pan slowly across the room.") moves into the rail,
  under the status text.
- The button runs `router.push('/dark-trigger')`.

**Navigation:**
- New route `src/app/dark-trigger.tsx`, registered in `src/app/_layout.tsx` as
  `<Stack.Screen name="dark-trigger" options={{ animation: 'slide_from_right' }} />`.
- It is a sub-screen of Infrared, like `find.tsx` is of Room: **no ModeTabs**. Back (TopBar `back` icon) returns to
  Infrared. While a run is active, back first stops the run (cleanup, §4.7).

**Settings** (per review 13): **no new setting.** The mode follows the existing `irCamera` setting from the Infrared
screen: `'back'` → torch mode, `'front'` (the default) → screen mode. The intro `Tabs` write `irCamera`, so the Infrared
screen and the test always use the same camera. `darkListen` is cut with the mic (per review 9).

**Permissions:**
- Camera: already handled by `useCameraPermission()`.
- Window brightness and keep-screen-on: no permission needed. (The light sensor is P1, per review 9.)
- Microphone: cut to Later (Final), per review 9. There is no RECORD_AUDIO and no prebuild in Round 2.

**Haptics and voice** (`src/lib/feedback.ts`, which respects the voice and vibration settings), per review 7:
- **The phone rests during the whole run** in both modes (leaned on something, aimed at the spot). The user walks to the
  light switch and stays out of the beam, so haptics can't guide them. Voice is the cue:
  - at Start: "Turn the room lights off now."
  - at the end: "Test done. You can turn the lights on." plus the heading.
- Nothing is spoken during the run. Haptics: `feedback.done()` at the end only. No haptic at the light switches: the
  phone is resting and a buzz can shift it.
- With voice off, the intro says "Voice is off: come back after about a minute."

### States and exact copy

**`intro`** (camera preview live, normal AE):
- TopBar: back + title "Lights-off test".
- Below the CameraStage:
  - Heading: "Make it show itself"
  - Body: "Night-vision cameras switch on infrared lights when the room goes dark, and switch them off when light hits
    them. We switch our light on and off and watch for that."
  - Captions (per review 6 and 7):
    - "1. Lean the phone on something so it points at the spot. Start with the room lights on."
    - "2. Tap Start, then turn the room lights off and stay out of the way."
    - "3. Wait about a minute. We'll say when it's done."
  - `Tabs` items `[{key:'back',label:'Torch'},{key:'front',label:'Screen'}]`, bound to `irCamera` (per review 13), with
    a caption that depends on the tab:
    - torch: "Rear camera and torch. Put the phone about 1 m from the spot."
    - screen: "Front camera and a white screen. Put the screen 30 to 50 cm from the spot, facing it."
  - `PrimaryButton` "Start".

**`arming`** (≤ 3 s): "Getting ready. Hold still." The rear camera locks focus, the exposure is checked and fixed (§4.6,
per review 8) and the baseline is measured. The lights must still be on.

**`waitDark`** (timeout 20 s):
- Text: "Turn the room lights off now." The same sentence is spoken.
- Caption: "Waiting for the room to go dark…" In torch mode add: "The picture is very bright until then."
- If the room is already dark at arming, skip this state, show the caption "The room is already dark. Starting with our
  light. For the full test, start with the lights on.", and the run starts with S1. The best band is then `possible`
  (per review 1).
- Screen mode (per review 2): `ScreenLight` is already shown (black panel, brightness 1.0, bars hidden) during this state,
  so the brightness ramp ends before the room goes dark.

**`D1`, `S1`, `D2`, `S2`, `D3`** (`ProgressDots total={5} saved={index}`):

| Phase | Torch mode: stage tag | Torch mode: rail text | Screen mode |
|---|---|---|---|
| D1 | "DARK" | "Lights off seen. Keep away from the phone." | Native `ScreenLight` panel BLACK, brightness stays 1.0 (per review 2) |
| S1, S2 | "OUR LIGHT ON" | "Our light is on." | `ScreenLight` FULL (all `#FFFFFF`), brightness 1.0, nothing drawn on it |
| D2, D3 | "DARK" | "Our light is off." | `ScreenLight` BLACK, brightness 1.0 |

- **Torch mode extras:**
  - While a site is present in a dark window (outside the guards), a live ring sits on the preview: 3 dp `C.danger`
    circle, same look as the Infrared rings. No ring is drawn while our light is on, so torch glints never show up as
    rings (per review 15).
  - Below the text the caption "Infrared seen" appears, with no verdict during the run.
  - Window brightness stays at 0.1, so the screen's own glow barely lights the room.
  - `previewTorch={false}` and `irDetect={false}` on this screen's camera view (per review 12).
- **Screen mode (per review 2):** nothing is drawn on the panel during the run, not even a Stop button: at brightness
  1.0 any pixel is a light source. System Back stops the run (`ScreenLight` hides the bars, a swipe still reaches Back).
- `#FFFFFF` / `#000000` are functional light sources, not decorative colours. `#000000` keeps OLED pixels off; `C.base`
  is not true black.

**`result`:**
- Torch mode: the preview stays live with the result ring at the site. Screen mode returns to the normal kit.
- `Tag` with the band ("REACTED" / "MAY HAVE REACTED" / "STEADY INFRARED" / "NO INFRARED" / "CAN'T TELL").
- Heading and body by band (`{…}` = measured values from the verdict):

| Band | Heading | Body |
|---|---|---|
| `reacted` | "It reacted to our light" | "Its infrared came on {dL} s after the room went dark. After each of our 2 flashes it was off, then came back after {d1} s and {d2} s. Many night-vision cameras do this. Look closely at what is at the ring." (per review 5: we never see the IR while our light is on, so the copy doesn't say it "went off when our light came on") |
| `possible` | "It may have reacted" | "Infrared came back after our light only once, or with different timings, which can happen by chance. Run the test again with the lights on at the start." |
| `steady` | "Infrared stayed on" | "It was already on when our light went off. Remote controls, infrared lamps and some cameras do this. A camera may also have missed our light: move closer and run it again." |
| `none` | "No infrared light seen" | "Nothing glowed that this phone's camera can see while it was dark. Many cameras have no infrared light, use one this phone can't see, or keep it off, so check this spot in other ways too." (per review 16) |
| `inconclusive` | "Can't tell" | reason line: `not_dark` "The room was not dark enough. Close the curtains or try at night." · `moved` "The phone moved during the test. Rest it on something and run it again." · `stopped` "The test stopped early." · `mixed` "Infrared changed, but not in step with our light." · `no_dark` "We didn't see the room go dark. Turn the lights off within 20 seconds of tapping Start." |

- Evidence facts (two-column grid, `T.label` key over a `T.mono` value, the same `Fact` pattern as `spot.tsx`). Only
  measured values appear:
  - `LIGHTS OFF → IR ON`: "2.3 s" / "not seen" / "already dark"
  - `OFF AFTER LIGHT 1` (per review 5): "yes" / "no, still on" / "was not on before"
  - `BACK AFTER LIGHT 1`: "2.1 s" / "not within 12 s"
  - `OFF AFTER LIGHT 2` and `BACK AFTER LIGHT 2`: the same values
  - `OUR LIGHT ON THE SCENE` (per review 18): "9 → 142" (median scene brightness the phone saw, dark vs lit; it is not
    the light at the target's sensor). Add " (weak)" when the rise is below `STIM_RISE_MIN`.
  - `ALSO SEEN`: "1 steady glow" (other sites), shown only when non-zero
- Timeline strip: moved to Later (Final), per review 9. The facts carry the same numbers.
- Caption (always): "A reaction is a strong sign, not proof: photocell night lights react the same way. No reaction does
  not mean there is no camera."
- Actions:
  - `PrimaryButton` "Run again"
  - `TextButton` icon `privacy`, tone `focus`, "What to do if it looks like a camera" → `/guide`
  - `TextButton` "Back to Infrared"
- Spoken at entry: "Test done. You can turn the lights on. " + the heading (per review 7).

**`stopped`** (blur, background, camera error, Stop): one line "Test stopped." plus the reason (`no_dark` copy above,
or the native camera error message), then `PrimaryButton` "Run again".

## 4. Native design

### 4.1 Stimulus per camera (decided)
- **Rear camera + torch (default):** use `FLASH_MODE_TORCH` in the dark-mode repeating request, the same mechanism the
  scans already use. The A52s rear is per-frame control with torch lag 0.
- **`CameraManager.setTorchMode()` is rejected:**
  - While our rear camera is open, its torch is unavailable to `CameraManager` (`CAMERA_IN_USE`).
  - While the front camera is open, it might work, depending on the HAL (`MAX_CAMERAS_IN_USE`), but the torch then
    lights the side the front camera cannot see. That breaks the physical constraint.
- **Front camera + screen (rewritten per review 2):**
  - Reuse `ScreenLight.kt` from docs/TWO_LIGHT.md (native panel on `decorView`, main thread, saves and restores the
    window attributes, hides the system bars, idempotent `hide()`). Add one light value, `TlLight.FULL` (the whole panel
    `#FFFFFF`), next to `BLACK / NEAR / FAR`.
  - `show()` at the start of `arming` sets brightness 1.0 **once**. It stays at 1.0 until `hide()`. Only the panel
    content switches BLACK ↔ FULL. OLED black pixels are off, so a black panel at brightness 1.0 emits no light, and a
    content change shows at the next vsync. The ~1.4 s brightness ramp (`mBrightnessRampFastIncrease=0.706/s`) is never
    on the measured path.
  - The no-JS-panel rule and the `requestAnimationFrame` ack are dropped. The switch time is the `TlChange.tNs` from
    `ScreenLight`'s Choreographer callback, already in the camera's timebase.
  - `FLAG_KEEP_SCREEN_ON` is set for the whole run in both modes. The run takes up to about 75 s plus the wait for dark,
    and Samsung's default screen timeout is 30 s.

### 4.2 Files
- `IrDetector.kt` (P0, about 15 lines):
  - Add `data class Det(val x: Double, val y: Double, val strength: Int, val strong: Boolean, val white: Boolean)`.
  - Add `var lastDets: List<Det> = emptyList(); private set`, filled in step 3 of `process()` from `dets` (upright,
    normalised, mirrored for the front camera, already tint-filtered).
  - Tracking is unchanged. Dark Trigger uses the raw per-frame detections, not the held/faded marks, because the hold
    would blur the timing.
- `LightProbe.kt` (new, **P1, log only**, per review 9 and 10. P0 detects lights-off from the camera alone, which works
  because the exposure is fixed before waitDark in every mode, §4.6):
  - Per review 10, the sensor is on-change, so it is treated as a step function: the latest value holds until the next
    event. "Dark" means below the threshold for ≥ 400 ms, not "2 samples in a row". It is read only before the first
    stimulus, because in screen mode the white panel reaches the light sensor.
  - `class LightProbe(context)` with `start(handler: Handler)`, `stop()`, `val available` and `fun drain(): List<Pair<Double, Float>>`
    (t ms, lux).
  - Registers `Sensor.TYPE_LIGHT` at 200 000 µs on the given handler (the camera thread), so it needs no locks.
  - Timestamp: `e.timestamp / 1e6`. On the first event, check that `abs(e.timestamp - SystemClock.elapsedRealtimeNanos()) < 1 s`.
    If not, it uses `elapsedRealtimeNanos()` at delivery and logs `alsTs=delivery`.
- `DarkSession.kt` (new, P0, about 110 lines). It is a plain object owned by `GlintCamera` and touched only on the
  camera thread.
  - `opts`, `exposureMode` (`"manual"` / `"ae-lock"`), `lockedExpNs`, `lockedIso` (for the per-frame check, per review
    8), `seq` (stimulus request counter), `ackedSeq`, `tsOffsetNs` (0 when the source is REALTIME).
  - `samples: ArrayList<Map>` and `fun add(tMs, mean, gyro, dets)`, which keeps at most 6 dets, rounded to 3 decimals,
    and `strength`.
  - `fun flushIfDue(nowMs): Map?` returns every 200 ms `{kind:'samples', s:[...]}` and, P1 only, `{kind:'lux', s:[...]}`
    (from `LightProbe.drain()`).
  - Each sample also carries `ex: 0|1`: 1 when the result's `SENSOR_EXPOSURE_TIME` or `SENSOR_SENSITIVITY` moved more than
    2% from the locked value. That is the same rule as TWO_LIGHT, and analysis treats such samples as unjudgeable (per
    review 8).
  - Stats for the 1 s log line: frames, process ms p50/p95, last mean, number of dets.
  - `fun timestampMs(imgTs: Long) = (imgTs + tsOffsetNs) / 1e6`. If `SENSOR_INFO_TIMESTAMP_SOURCE != REALTIME`,
    `tsOffsetNs` is the minimum over the first 10 frames of `elapsedRealtimeNanos() - img.timestamp`.
- `GlintCamera.kt` (P0, about 150 lines). New mode values `"dark-arming"` and `"dark"`, alongside
  `preview / metering / scanning`.
  - `data class DarkOptions(val stimulus: String = "torch", val exposureNs: Long = 20_000_000, val iso: Int = 800, val afLock: Boolean = true, val listen: Boolean = false)`.
  - `fun startDark(o: DarkOptions): Boolean`:
    - Returns false synchronously when released, when the stimulus is torch but `facing != "back" || !hasFlash`, or
      when it is screen but `facing != "front"`.
    - On the handler, require `session` and `mode == "preview"`, then: `ir.reset()`, `dark = DarkSession(o)`,
      `motion.start()` (and `light.start(handler)` in P1).
    - **(per review 12)** If the handler-side check fails, emit `{kind:'stopped', reason:'error', message:'Camera not
      ready'}` instead of returning silently. JS also stops with that message when `ready` hasn't arrived 4 s after
      `darkStart`.
    - Rear with `canManualFocus && afLock`: send an AF trigger (`AF_MODE_AUTO` + `AF_TRIGGER_START`, tag `"dark-af"`)
      and wait for FOCUSED/NOT_FOCUSED_LOCKED or 1500 ms. Store `lockedFocus` from `LENS_FOCUS_DISTANCE`.
    - Then `setRepeatingRequest(darkRequest(false), darkCallback, handler)` and `mode = "dark"`.
  - `private fun darkRequest(stim: Boolean): CaptureRequest`:
    - `baseRequest(withReader = true)`, `CONTROL_AWB_LOCK = true` (locked with the lights on, so tint stays stable).
    - Rear (`manual`) or front trying manual: `CONTROL_AE_MODE_OFF`, `SENSOR_EXPOSURE_TIME = exposureNs`,
      `SENSOR_SENSITIVITY = iso`, `SENSOR_FRAME_DURATION = 33_333_333`.
    - Fallback: `CONTROL_AE_MODE_ON` + `CONTROL_AE_LOCK = true`, locked during arming with the lights still on (§4.6,
      per review 8).
    - Focus: if `manual && canManualFocus`, `AF_MODE_OFF` + `LENS_FOCUS_DISTANCE = lockedFocus`; if
      `afAvailableModes == [OFF]` (the A52s front camera), `AF_MODE_OFF` (per review 12); otherwise `AF_MODE_AUTO`
      (stays locked after the trigger).
    - `FLASH_MODE = TORCH` when `stim && facing == "back"`, else `OFF`. `setTag(DarkTag(dark.seq, stim))`.
  - Exposure check (rewritten per review 8). This is one shared helper with TWO_LIGHT's exposure strategy, so it is
    written once:
    - The rear camera has `MANUAL_SENSOR`, so it is `manual` with no probe.
    - Otherwise, when AE OFF and the exposure/sensitivity request keys are present, run an **image probe** during arming,
      with the lights on: 4 frames at 20 ms / ISO 800 alternating with 4 frames at 2.5 ms / ISO 100 (about 6 EV less),
      using `capture()` bursts tagged `"dark-probe"`. `manual` needs both:
      - the results echo the request within ±25%
      - median mean(bright) ≥ 3 × median mean(dim), or bright ≥ 200 while dim ≤ 120
      Result metadata alone can echo values a LIMITED HAL ignores.
    - Otherwise `ae-lock`: AE ON with `CONTROL_AE_EXPOSURE_COMPENSATION` at its maximum (+2 EV on the A52s front: range
      ±20 steps of 0.1). Wait for `AE_STATE == CONVERGED`, or 1500 ms, then set `CONTROL_AE_LOCK = true`. This happens
      **before waitDark, with the lights on**, so the exposure is fixed for the whole run as it is in `manual`.
    - Then emit `ready` with `lockedExpNs` and `lockedIso` from the last result. Device test D5 records which mode the
      front camera gets.
  - `fun setDarkStimulus(on: Boolean)`: `dark.seq++`, `setRepeatingRequest(darkRequest(on))`. Torch mode only; screen
    mode never calls it.
  - `lockDarkExposure()` is removed (per review 8): the exposure is fixed in arming in both modes.
  - `fun stopDark(reason: String)`:
    - `light.stop()`, `motion.stop()`, final flush, emit `{kind:'stopped', reason}`, `dark = null`, `startPreview()`
      (AE on, torch off).
    - It is idempotent.
  - `darkCallback.onCaptureStarted(timestamp)`: when `tag.seq > dark.ackedSeq`, this is the first frame exposed with the
    new torch state. Set `ackedSeq`, then emit `{kind:'torch', on: tag.stim, t: timestampMs(timestamp), flashState: -1}`.
    `onCaptureCompleted` logs `FLASH_STATE` for that frame number, for the log only.
  - `onImage`: new first branch `if (mode == "dark") { onDarkFrame(img); return }`.
    - Every frame: `t = dark.timestampMs(img.timestamp)`, `YuvUtil.copyY`, `ir.process(...)`,
      `dark.add(t, ir.sceneMean, motion.speed, ir.lastDets)`, then `dark.flushIfDue(...)?.let(listener::camDark)`.
    - If p95 process time is over 25 ms, analyse every 2nd frame (`dark.stride = 2`, logged).
  - `teardown()`: if `dark != null`, run `light.stop()`, emit `stopped` with reason `"closed"` (or the error), and set
    `dark = null`. The existing `busy` test in `teardown` (`metering || scanning`) must also cover `mode.startsWith("dark")`
    (per review 12).
  - `startScan` returns false while `mode` starts with `"dark"`. The existing `setIrDetect`, `setZoom` and
    `setPreviewTorch` already only touch `mode == "preview"`.
  - `Listener` gains `fun camDark(data: Map<String, Any?>)`.
- `GlintView.kt` (P0):
  - New `EventDispatcher` `onDarkTrigger`.
  - `override fun camDark(d) = main.post { onDarkTrigger(clean(d)) }`.
  - `darkStart(o)` throws `E_NOT_READY` like `startScan`. Also add `darkStimulus(on)` and `darkStop()`
    (`darkLockExposure` is removed, per review 8).
  - Screen mode (per review 2): `darkScreen(on: Boolean)` posts to main and calls `ScreenLight.run` with one step
    (`FULL` or `BLACK`). Each `TlChange` is forwarded as `{kind:'screen', on, t}` on `onDarkTrigger`, in the
    elapsedRealtime base. `darkStart` in screen mode calls `ScreenLight.show()`; `darkStop`, `teardown` and `destroy` call
    `hide()`.
  - `setActive(false)` and `destroy()` already close the camera, so teardown emits `stopped`.
- `GlintModule.kt` (P0):
  - `class DarkOptionsRecord : Record`, with fields matching `DarkOptions`.
  - In the View block: `Events(..., "onDarkTrigger")`, `AsyncFunction("darkStart") { view, o: DarkOptionsRecord -> view.darkStart(o.toOptions()) }`,
    plus `darkStimulus(view, on: Boolean)`, `darkScreen(view, on: Boolean)` and `darkStop(view)` (per review 2 and 8).
  - Module functions:
    - `Function("clockMs") { SystemClock.elapsedRealtimeNanos() / 1e6 }`
    - `Function("darkWindow") { brightness: Double?, keepOn: Boolean -> ... }` runs on
      `appContext.currentActivity?.runOnUiThread`. It sets `screenBrightness` (null → `BRIGHTNESS_OVERRIDE_NONE`) and
      adds or clears `FLAG_KEEP_SCREEN_ON`. **Torch mode only** (0.1 + keep on). Screen mode's window is owned by
      `ScreenLight` (per review 2).
    - `Function("darkLog") { line: String -> Log.i("GLINT_DARK", line) }`
    - P1: `Function("writeDarkTrace") { name: String, json: String -> path }` writes to `files/dark/<safe name>.json`.
  - `OnActivityEntersBackground` also calls the same reset (brightness NONE, clear keep-on), as a safety net if JS is
    already suspended.
- `ClickDetector.kt` (**moved to Later (Final), per review 9**. The design is kept for reference only; nothing below
  is built in Round 2):
  - `AudioRecord` with `MediaRecorder.AudioSource.UNPROCESSED` when `AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED`
    is `"true"`, else `MIC`. 48 kHz mono PCM16, read in 10 ms chunks on its own thread `glint-mic`.
  - Signal chain: a first-order high-pass at 2 kHz, then energy per 2.5 ms block. The noise floor is an EMA of the
    log-energy with τ = 1 s.
  - A click is a block > floor + 15 dB, after ≥ 100 ms below floor + 6 dB, that returns below floor + 6 dB within
    40 ms. Refractory 300 ms.
  - Time: `AudioRecord.getTimestamp(ts, AudioTimestamp.TIMEBASE_BOOTTIME)`, then
    `t = ts.nanoTime + (frame - ts.framePosition) * 1e9 / 48000`, in the elapsedRealtime base.
  - Emits `{kind:'click', t, db, ms}`. Audio is never stored; only the event leaves the detector.
  - Needs `android.permission.RECORD_AUDIO` in `app.json`, then `npx expo prebuild --platform android --no-install`
    (recreates `android/`), then a full build.

### 4.3 Threading
- **Camera thread (`glint-camera`):** owns Camera2, `IrDetector`, `DarkSession`, `LightProbe` callbacks (registered
  with that handler), the batching and the stats.
- **Main thread:** gets events (`main.post`), the window brightness and flag changes (`runOnUiThread`), and
  `ScreenLight` with its Choreographer callback (screen mode, per review 2).
- (`glint-mic` moved to Later with the mic, per review 9.)
- **JS:** the schedule runs on a 100 ms `setInterval` tick plus every incoming event. All decisions use native
  timestamps, so JS timer jitter only shifts *when* a light switches, never the *measured* time.

### 4.4 One clock
- Everything is in **ms on the `SystemClock.elapsedRealtimeNanos()` base**, as a JS number.
- **Camera frames:** `Image.timestamp` = `SENSOR_TIMESTAMP`. The source is REALTIME on both A52s cameras (checked).
  Otherwise use the offset estimate in `DarkSession`.
- **Torch switch:** `onCaptureStarted` timestamp of the first frame of the new request. That is exact on per-frame
  devices. On others, `ready.perFrame = false` and the guard is wider. **(per review 11)** The ack comes about 3–8 frames
  (100–270 ms) after the request, because `pipelineMaxDepth` is 8 and in-flight requests finish first. That delay is
  fine: only the ack time is measured.
- **ALS:** `SensorEvent.timestamp` (boot-time base), checked as above.
- (Mic: Later, per review 9.)
- **Screen switch** (native, rewritten per review 2):
  - `ScreenLight`'s Choreographer `frameTimeNanos` + (elapsedRealtimeNanos − nanoTime) is sent as
    `{kind:'screen', on, t}`.
  - The display adds 2–3 vsyncs after that (8–25 ms at 120 Hz). The brightness never changes during the run, so there
    is no ramp.
  - The first camera frame whose mean crosses halfway between dark and lit is logged as `stimMeasuredT`, to check the
    guard.

### 4.5 Frame-drop margins around light changes
Samples inside these windows are ignored by the decision logic:

| Change | Before | After | Why |
|---|---|---|---|
| Torch, per-frame control | 40 ms | 150 ms | A52s: lag 0, but the last frame of each run has rolling-shutter bleed. Drop that frame, the switch frame and one more |
| Torch, not per-frame | 70 ms | 300 ms | 1–2 frames of unknown latency |
| Screen | 50 ms | 200 ms | Display latency plus one frame of rolling shutter. The brightness stays constant (per review 2) |
| Room lights off | 0 | 250 ms | LED bulbs fade |

Delays are always measured from the change itself, not from the end of the guard.

### 4.6 Exposure strategy
- **Fixed exposure from `arming` until the end:** 20 ms (2 × 10 ms, flicker-free under 50 Hz mains, the same rule as
  scans), ISO 800, 30 fps, AWB locked, focus locked.
- With the lights on the frame saturates (fine: nothing is judged then). The moment the lights go off, the frame is
  correct, with **no AE recovery lag**. Our light floods it, and when our light goes off the very next frame is dark
  again. This is what makes the "absent at the start of the dark window" test valid.
- **`ae-lock` fallback** (front camera, if the image probe shows manual is not honoured), rewritten per review 8:
  - AE converges **with the lights on**, at +2 EV compensation, and is locked at the end of arming. From then on it
    behaves like `manual`: no AE in the dark, no recovery transient, and L counts normally.
  - The old "AE until lights-off + 1200 ms" design is dropped. In the dark, AE would raise the gain to the maximum. The
    dark-window `lit` test (based on `meanOn`) could then fail on noise, and the result would depend on how fast AE
    is.
  - The exposure locked with the lights on is shorter than `manual`'s 20 ms / ISO 800, so dim IR looks weaker. D5 checks
    that the remote is still `strong` at that exposure. If it isn't, screen mode is not offered on this phone (torch only)
    and RESULTS says so. It does not go back to locking after lights-off.
- Any sample with `ex = 1` (the exposure moved from the locked value) is treated like a guard sample: it is not judged
  (per review 8).
- The initial values are tuning targets. The log has `mean`, peak strengths and `procMs` (§7).
- **(per review 15)** AWB is locked under the room light, which can shift the IR tint from what `IrDetector`'s tint test
  was tuned on (auto AWB in the dark). The `stat` log carries the tint of the top det, and D0/D2 check that the remote
  still reads `purple`/`white`. If it doesn't, use `CONTROL_AWB_MODE_DAYLIGHT` instead of the lock.

### 4.7 Cleanup (all paths go through `stopDark` / `teardown`, and JS `abort()`)
- **Blur:** the `useFocusEffect` cleanup calls `abort('blur')`. JS then calls `view.darkStop()`,
  `Glint.darkWindow(null, false)` and `feedback.stop()`; in screen mode `darkStop` also runs `ScreenLight.hide()`.
  `active=false` closes the camera, so `teardown` emits `stopped`. `abort()` does nothing in `done`, `result` or
  `stopped`: pushing `/guide` from the result blurs the screen and must not rewrite the verdict (per review 12).
- **Background:** an `AppState` listener sees `background` and calls `abort('background')`. Native
  `OnActivityEntersBackground` resets the window anyway.
- **Camera error or disconnect, including permission revoked:** `teardown(reason)` emits `stopped{reason:'error'}` plus
  `onCameraError`. JS shows the `stopped` state.
- (The mic cleanup path moved to Later with the mic, per review 9.)
- **Invariant, tested in schedule tests:** every exit path emits `stim off` before `finish`. Brightness is never left
  overridden, and the torch is never left on (stopDark → `startPreview()` with `FLASH_MODE_OFF`).

## 5. TS API (exact additions)

`modules/glint/src/Glint.types.ts`:
```ts
/** [x, y, strength, strong (1 = peak>=150 & contrast>=70), white (1) | purple (0)]; x,y upright 0..1 (front mirrored) */
export type DarkDet = [number, number, number, 0 | 1, 0 | 1];
/** one analysed camera frame; t = ms on the elapsedRealtime clock */
/** ex: 1 = exposure moved > 2% from the locked value on this frame (not judged), per review 8 */
export type DarkSample = { t: number; mean: number; gyro: number; ex: 0 | 1; d: DarkDet[] };
export type DarkLux = { t: number; lux: number };                 // P1
export type DarkStopReason = 'user' | 'closed' | 'error' | 'background';
export type DarkEvent =
  | { kind: 'ready'; t: number; facing: 'back' | 'front'; exposure: 'manual' | 'ae-lock'; exposureNs: number; iso: number;
      tsSource: 'realtime' | 'estimated'; perFrame: boolean; torch: boolean; als: boolean }
  | { kind: 'samples'; s: DarkSample[] }
  | { kind: 'lux'; s: DarkLux[] }                                 // P1
  | { kind: 'torch'; on: boolean; t: number; flashState: number }
  | { kind: 'screen'; on: boolean; t: number }                    // per review 2: ScreenLight's Choreographer time
  | { kind: 'stopped'; reason: DarkStopReason; message?: string };
export type DarkOptions = { stimulus: 'torch' | 'screen'; exposureNs?: number; iso?: number; afLock?: boolean };
```
In `GlintCameraViewProps`, add `onDarkTrigger?: Ev<DarkEvent>;`

In `GlintCameraViewRef`, add:
```ts
  /** Lights-off test: fixed exposure, per-frame IR samples, light sensor; 'ready' arrives as an event */
  darkStart: (o: DarkOptions) => Promise<void>;
  /** torch mode only: the exact switch time arrives as { kind: 'torch' } */
  darkStimulus: (on: boolean) => Promise<void>;
  /** screen mode only (per review 2): FULL white or BLACK; the switch time arrives as { kind: 'screen' } */
  darkScreen: (on: boolean) => Promise<void>;
  darkStop: () => Promise<void>;
```
`modules/glint/src/GlintModule.ts`:
```ts
  /** SystemClock.elapsedRealtimeNanos() / 1e6: the clock every Dark Trigger timestamp uses */
  clockMs(): number;
  /** window brightness 0..1 (null = system default), and keep the screen on */
  darkWindow(brightness: number | null, keepOn: boolean): void;
  /** one logcat line under GLINT_DARK */
  darkLog(line: string): void;
  /** P1: dev trace export (files/dark/<name>.json), returns the path */
  writeDarkTrace(name: string, json: string): string;
```
Kotlin: `Function("darkWindow") { brightness: Double?, keepOn: Boolean -> ... }`. It takes two positional arguments, so
every call in §4 written as `darkWindow({ brightness, keepOn })` means `Glint.darkWindow(brightness, keepOn)`.

`src/lib/darkTrigger/` (pure, no React Native imports, type-only imports, so Node 24 runs it directly):
```ts
// core.ts
export const DT = { /* every constant in §6, exported so the log can include it */ } as const;
export type TraceEvent =
  | { kind: 'baseline'; t: number; meanOn: number; luxOn: number | null; alreadyDark: boolean }
  | { kind: 'lightsOff'; t: number; source: 'camera' | 'als' }
  | { kind: 'stim'; k: 1 | 2; on: boolean; t: number; source: 'torch' | 'screen'; perFrame: boolean }
  | { kind: 'end'; t: number; reason: 'done' | 'user' | 'no_dark' | 'error' | 'blur' | 'background' };
// per review 8 and 9: no 'aeLock' event (exposure is fixed in arming), no 'mask' / clicks (mic moved to Later)
export type Trace = { version: 1; mode: 'torch' | 'screen'; exposure: 'manual' | 'ae-lock';
  samples: DarkSample[]; lux: DarkLux[]; events: TraceEvent[] };
export type WindowState = 'startOn' | 'cameOn' | 'off' | 'unsteady';
export type DarkWin = { name: 'D1' | 'D2' | 'D3'; change: number; t0: number; t1: number; valid: boolean; why: 'lit' | 'moved' | 'short' | null };
export type SiteWin = { state: WindowState; onsetMs: number | null; endOn: boolean; frac: number };
export type Site = { id: number; x: number; y: number; hits: number; wins: (SiteWin | null)[] };
export type Transition = { name: 'L' | 'S1' | 'R1' | 'S2' | 'R2'; result: 'followed' | 'contradicted' | 'n/a'; delayMs: number | null };
export type Band = 'reacted' | 'possible' | 'steady' | 'none' | 'inconclusive';
export type Verdict = {
  band: Band; reason: 'not_dark' | 'moved' | 'stopped' | 'mixed' | 'no_dark' | null;
  site: Site | null; otherSteady: number; transitions: Transition[];
  /** per review 1: independent observations. echoes = k with D_k.endOn && D_{k+1}.cameOn (0..2) */
  echoes: number; lightsOffSeen: boolean; contradicted: number;
  delaysMs: number[]; delaySpreadMs: number | null; stimRise: (number | null)[]; weakLight: boolean;
  title: string; body: string; tag: string; facts: { k: string; v: string }[]; caption: string;
  // timeline moved to Later (per review 9)
};
export function darkWindows(tr: Trace, p?: typeof DT): DarkWin[];
export function findSites(tr: Trace, wins: DarkWin[], p?: typeof DT): Site[];
export function classifyWindow(tr: Trace, site: Site, w: DarkWin, p?: typeof DT): SiteWin;
export function analyze(tr: Trace, p?: typeof DT): Verdict;
/** live helpers for the schedule */
export function lightsOffAt(samples: DarkSample[], lux: DarkLux[], base: { meanOn: number; luxOn: number | null }, p?: typeof DT): { t: number; source: 'camera' | 'als' } | null;
/** per review 3: current present run of a CANDIDATE site only (absent for >= guardAfter + MIN_GAP_MS after `change`);
 *  sites already present at the window start never count */
export function candidateOnMs(samples: DarkSample[], change: number, guardAfter: number, now: number, p?: typeof DT): number;
// schedule.ts
export type Phase = 'arming' | 'waitDark' | 'D1' | 'S1' | 'D2' | 'S2' | 'D3' | 'done' | 'stopped';
export type Action =
  | { a: 'say'; text: string } | { a: 'haptic'; kind: 'tick' | 'step' | 'done' }
  | { a: 'stim'; k: 1 | 2; on: boolean }                       // no 'lockExposure' (per review 8)
  | { a: 'finish'; reason: 'done' | 'user' | 'no_dark' | 'error' | 'blur' | 'background' };
export type Run = { phase: Phase; trace: Trace; phaseAt: number; jitter: [number, number]; pendingStim: { k: 1 | 2; on: boolean; asked: number } | null; /* … */ };
export function startRun(o: { mode: 'torch' | 'screen'; exposure: 'manual' | 'ae-lock'; perFrame: boolean; seed: number; now: number }): Run;
export function step(r: Run, i: { now: number; samples?: DarkSample[]; lux?: DarkLux[]; ack?: { on: boolean; t: number }; stopped?: { reason: DarkStopReason; message?: string } }): { r: Run; actions: Action[] };
// per review 12: `ready` must arrive within READY_TIMEOUT_MS of startRun, else finish('error')
export function abort(r: Run, reason: 'user' | 'blur' | 'background' | 'error', now: number): { r: Run; actions: Action[] };
```
`src/lib/darkTrigger/index.ts` re-exports both files.

## 6. Decision logic

### 6.1 Schedule (`schedule.ts`)

```
arming ─▶ waitDark ─(lights off seen)─▶ D1 ─▶ S1 ─▶ D2 ─▶ S2 ─▶ D3 ─▶ done
          (≤20 s, else stopped no_dark)    our light: off  ON  off  ON  off
```

1. **`arming`.** Needs `ready`, then 1000 ms of samples. The baseline is
   `meanOn = median(mean)` and `luxOn = median(lux)`. `alreadyDark = meanOn < DARK_ABS && (luxOn == null || luxOn < LUX_DARK_ABS)`.
   If already dark, go straight to S1 (the L transition is not scored).
2. **`waitDark`.** Says "Turn the room lights off now."
   - `lightsOffAt()` returns the time of the *first* sample of a run of ≥ `DARK_CONFIRM_MS` where
     `mean < darkThr = min(DARK_CEIL, max(DARK_ABS, DARK_REL × meanOn))`.
   - P0 uses the camera only (per review 9 and 10): the exposure is fixed before waitDark in both exposure modes, so the
     camera drop is reliable. In P1 the ALS is logged as a cross-check (`camMinusAlsMs`). It is a step function
     (on-change sensor, smoothed over about 0.8 s), dark for ≥ 400 ms, and it never decides `lightsOff`.
   - No haptic (per review 7).
3. **`D1`.**
   - Ends when `now - t0 ≥ D1_MIN` and `candidateOnMs ≥ D_HOLD_ON` (per review 3: only a site that was absent after the
     change can end a window early, so a steady glow elsewhere never cuts it short).
   - Otherwise ends at `D1_MAX` (12 s). `D1_IDLE` is removed (per review 14).
4. **`S_k`.**
   - `stim on` (no haptic, per review 7). The window starts at the native ack (`torch` or `screen` event).
   - It lasts `S_BASE + jitter_k`, with `jitter_k = seeded uniform(0, S_JITTER)` (mulberry32, the seed logged), which
     breaks alignment with periodic sources and with anticipation. Then `stim off`.
5. **`D2`, `D3`.**
   - End when `now - t0 ≥ D_MIN` and `candidateOnMs ≥ D_HOLD_ON` (per review 3).
   - If a site was on at the end of the previous dark window, wait up to `D_MAX` for it to come back. Otherwise end at
     `D_IDLE`.
6. **`done`.** `finish('done')`, then `analyze(trace)`, then the result.
7. **`abort()`** from any phase: `stim off` if it is on, then `finish(reason)`. The trace keeps everything for the log.

Typical length: about 33 s with a camera that has a 2 s delay (D windows of about 4.5 s because `D_HOLD_ON` is now
2.5 s, per review 1); at most about 75 s after lights-off, plus up to 20 s of waitDark.

### 6.2 Analysis (`core.ts › analyze`)
1. **Dark windows.** D1 = [lightsOff, S1 on). D2 = [S1 off, S2 on). D3 = [S2 off, end). Each window starts at
   `change + guardAfter` and ends at `next change - guardBefore`. A window is invalid:
   - `lit`: fewer than `VALID_DARK_FRAC` of its samples are below `darkThr`, or the mean stays
     `> max(LIT_ABS, LIT_REL × meanOn)` for ≥ `LIT_MS`
   - `moved`: `gyro > MOVE_RAD_S` on more than `MOVE_FRAC` of its samples
   - `short`: fewer than `MIN_WIN_MS` of samples
2. **Sites.**
   - Take strong dets from the valid dark windows only.
   - Greedy-cluster them by strength, descending: join the nearest site whose running centroid is within `SITE_R`,
     else open a new one (max `MAX_SITES`).
   - Keep sites with `≥ MIN_SITE_HITS` strong hits.
   - Dets from light-on windows are never used, so torch glints can't become sites.
3. **Presence for a site** at sample *i*:
   - `seen_i` = any det within `SITE_R` of the centroid. Strong dets always count; weak dets count only if the site had
     a strong det in the last 1000 ms (the same hysteresis idea as `IrDetector`).
   - `present_i` = `seen` within the last `HOLD_MS`, computed **only from samples inside the same window**, so nothing
     carries over from the light-on window.
4. **`classifyWindow`:**
   - **Onset** is the first `seen` sample *s* where `present` holds on ≥ `CONFIRM_FRAC` of the samples in
     [s, s + `CONFIRM_MS`]. `onsetMs = t_s − change`.
   - **`endOn`** = `present` on ≥ `END_ON_FRAC` of the samples in the last `END_ON_MS` of the window.
   - **State:**
     - `startOn`: the onset is ≤ `START_MS` after the window start
     - `cameOn`: `onsetMs ≥ guardAfter + MIN_GAP_MS`, `present` on ≥ `AFTER_FRAC` of the samples after the onset, and
       `seen` on ≤ `BEFORE_FRAC` of the samples before it
     - `off`: no onset and `seen` ≤ `BEFORE_FRAC` overall
     - `unsteady`: anything else
5. **Transitions** for each site (rewritten per review 1). S_k and R_k come from **one** observation (what D_{k+1} did
   after D_k ended on), so they are no longer counted as two pieces of evidence.
   - **L** (D1 only if lights-off was seen in-run): `cameOn` means followed, `delay = onsetMs`. `startOn` means `n/a`,
     not a contradiction: we can't see what it did while the lights were on. (No `AE_SETTLE_MS` rule: the exposure is
     fixed before lights-off in both modes, per review 8.)
   - **For k = 1, 2**, with `pre = D_k.endOn` and `post = D_{k+1}`:
     - `pre && post.cameOn`: an **echo**. S_k and R_k are followed (delay = `post.onsetMs`).
     - `pre && post.off`: S_k followed, R_k `n/a`, **not an echo**. A source that was simply released also gives this.
     - `pre && (post.startOn || post.unsteady)`: S_k contradicted
     - `!pre`: both `n/a`
     - D_{k+1} invalid: both `n/a`, and the reason is recorded
   - `transitions` keeps all five for the facts and the log.
6. **Delay consistency.** Over the followed L/R delays (all are dark-to-night delays), with ≥ 2 values:
   `spread = max − min`; consistent if `spread ≤ max(DELAY_TOL_ABS, DELAY_TOL_REL × median)`. **With fewer than 2 values
   it is not consistent** (per review 1: the original left this undefined).
7. **Band per site**, then the verdict takes the highest-ranked site (`reacted > possible > steady > inconclusive >
   none`).
   - **`reacted`:** `echoes == 2`, L followed (so lights-off was seen in-run), the 3 delays (L, R1, R2) consistent,
     `contradicted == 0`, and D2 and D3 valid.
   - **`possible`:** `contradicted == 0`, not `reacted`, and either `echoes == 2`, or `echoes == 1` with L followed and
     the 2 delays consistent. This covers an already-dark start, one cycle only, or inconsistent delays.
   - **`steady`:** `contradicted ≥ 1` and `echoes == 0`.
   - **`inconclusive` / `mixed`:** `contradicted ≥ 1` and `echoes ≥ 1`, **or** any site that was seen but matches none
     of the above (for example on in D1 only, or one echo without L). Per review 4, a site that was seen **never**
     falls through to `none`.
   - **`none`:** only when there are no sites at all and D2 and D3 are valid; else `inconclusive` (`not_dark` /
     `moved`).
   - **Run validity wins first:** `end.reason ≠ 'done'` → `inconclusive` / `stopped` (or `no_dark`). D2 or D3 invalid →
     `inconclusive`, unless the band is `reacted`, which can't happen then.
   - **Basis:** a review prototype (a simplified Monte-Carlo: 30 fps, perfect detection, the §6.1 adaptive schedule,
     2000 runs per model). With the original rule a randomly pressed remote scored `reacted` in 3–6% of runs and
     `possible` in 10–25%. With this rule and the §6.3 values it scored ≤0.1% and ≤9.3%, across press rates 0.15–0.5/s
     and holds 0.3–6 s. The real figure is whatever `remote_random` in `tools/dark-trigger.test.mjs` measures once it is
     built. Only that figure may be quoted.
8. **Light check.** `stimRise_k = median(mean in S_k after guard) − median(mean in last 1000 ms of D_k)`.
   `weakLight = all rises < STIM_RISE_MIN`. It adds the "(weak)" fact. It never raises a band.
9. **Click:** moved to Later (Final), per review 9.
10. **Output.** `title`, `body`, `tag`, `facts` and `caption` come from the §3 tables. Numbers are formatted from the
    verdict fields only (`(ms/1000).toFixed(1)`).

### 6.3 Thresholds (initial values)

| Name | Value | Why |
|---|---|---|
| `EXPOSURE_NS` / `ISO` | 20 ms / 800 | 2 × 10 ms flicker-safe; a remote or IR LED at 1–2 m saturates. Tune with the `peak` log |
| `GUARD_*` | see §4.5 | Rolling-shutter bleed, brightness ramp |
| `DARK_ABS` / `DARK_REL` / `DARK_CEIL` | 35 / 0.4 / 60 | `sceneMean` is a mean of 4×4 max-pooled cells (noise pushes it up). With the lights on at fixed exposure it is about 200+. A ceiling stops a dim-but-lit room counting as dark |
| `DARK_CONFIRM_MS` | 200 | 6 frames: ignores a hand passing over the lens |
| `LIT_ABS` / `LIT_REL` / `LIT_MS` | 60 / 0.6 / 500 | Lights back on during a dark window |
| `LUX_DARK_ABS` / `LUX_DARK_REL` / `LUX_DARK_CEIL` | 3 lx / 0.25 / 10 lx | P1 log-only cross-check; dark for ≥ 400 ms (step function, per review 10) |
| `WAIT_DARK_TIMEOUT_MS` | 20 000 | Time to reach a switch |
| `BASELINE_MS` / `AF_LOCK_TIMEOUT_MS` / `READY_TIMEOUT_MS` | 1000 / 1500 / 4000 | `READY_TIMEOUT_MS` per review 12 |
| `AE_CONVERGE_TIMEOUT_MS` | 1500 | ae-lock fallback, locked with the lights on (per review 8; `AE_LOCK_AFTER_MS` / `AE_SETTLE_MS` removed) |
| `D1_MIN` / `D1_MAX` | 3000 / 12 000 | Typical night delay is 0.5–5 s (estimate); allow up to 12 s. `D1_IDLE` removed (per review 14) |
| `S_BASE` / `S_JITTER` | 7000 / 1500 | Long enough for a 5–7 s day-switch delay; jitter against periodic sources |
| `D_MIN` / `D_HOLD_ON` / `D_IDLE` / `D_MAX` | 4000 / **2500** / 6000 / 12 000 | `D_HOLD_ON` 1500 → 2500 (per review 1): a random press rarely lasts 2.5 s, and a camera stays on |
| `SITE_R` / `MIN_SITE_HITS` / `MAX_SITES` | 0.08 / 6 / 6 | Hand shake at 1 m is less than 0.05 of the frame; 6 strong hits ≈ 0.2 s |
| `HOLD_MS` | 400 | NEC remotes repeat every about 108 ms and short repeat bursts are missed on many frames. At 30 fps, a 400 ms hold sees one with p ≈ 0.98 |
| `CONFIRM_MS` / `CONFIRM_FRAC` | 600 / 0.7 | |
| `START_MS` | 300 | On within 0.3 s of the guard end = it never went off |
| `MIN_GAP_MS` | 500 | Must be absent ≥ 0.5 s after our light went off |
| `AFTER_FRAC` / `BEFORE_FRAC` | 0.75 / 0.10 | Comes on and stays on; was really off before |
| `END_ON_MS` / `END_ON_FRAC` | 1000 / 0.7 | |
| `DELAY_TOL_ABS` / `DELAY_TOL_REL` | **1000 ms / 0.25** | Per review 1 (was 1500 / 0.5). Firmware delays should repeat; a person counting "one-and-two" is within ±0.4 s. Retune only with D12 data |
| `MOVE_RAD_S` / `MOVE_FRAC` | 0.35 / 0.3 | `MotionTracker.speed` |
| `VALID_DARK_FRAC` / `MIN_WIN_MS` | 0.7 / 1500 | |
| `STIM_RISE_MIN` | 12 | |
| `GUARD_SCREEN_BEFORE` / `GUARD_SCREEN_AFTER` | 50 / 200 | Per review 2 (was 350 ms after, for a brightness ramp that no longer happens) |

## 7. Logging: tag `GLINT_DARK`

`adb logcat -c && adb logcat -s GLINT_DARK:I`. Native writes directly; JS writes through `Glint.darkLog()`, one JSON
object per line.
- `ready {"facing":"back","exp":"manual","expNs":20000000,"iso":800,"tsSrc":"realtime","perFrame":true,"torch":true,"als":false,"frame":"1280x960","probe":{"bright":231,"dim":18,"echo":true}}`
  (`probe` per review 8; front only)
- `stat {"t":..,"fps":29.8,"stride":1,"procP50":6,"procP95":11,"mean":12.4,"nd":1,"top":[0.52,0.41,212,1,0],"lux":0.8}`,
  native, once per second. This is what tunes the exposure and the dark thresholds.
- `phase {"p":"S1","t":..,"jitter":930,"seed":12345}` (JS)
- `stim {"k":1,"on":true,"asked":..,"ack":..,"lagMs":34,"src":"torch","flashState":2}`. Native sends the ack and the
  next result's `FLASH_STATE`; JS adds `asked`.
- `lightsOff {"t":..,"src":"camera","meanOn":214,"thr":60,"luxOn":180,"alsT":..,"camMinusAlsMs":-310}`
- `verdict {...}` (JS) has:
  - `band`, `reason`, `followed`, `contradicted`, `delays`, `spread`, `stimRise`, `weak`
  - per site `{x,y,hits,wins:[{n,st,on,endOn,frac}]}`
  - per window `{n,t0,t1,valid,why}`
  - `params` (DT), `seed`, `mode`, `exposure`
- `trace {"path":"/…/files/dark/dt_20261219_2210.json","n":1234}` (P1, only when "Save scans on this phone" is on)
- (no `click` line: the mic moved to Later, per review 9)

## 8. Tests

### 8a. Laptop (`npm test`)
`package.json`: `"test": "node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test tools/explain.test.mjs tools/dark-trigger.test.mjs"`.

`tools/fixtures/darkTrigger.mjs` is a **simulated world** that drives the real `schedule.ts` and `core.ts` end to end.
- At 30 Hz it produces `DarkSample`s from:
  - the room light state (the user turns it off at a set time)
  - our light (the ack arrives 100–270 ms after the request for the torch and 20–50 ms for the screen, per reviews 2
    and 11; the light changes at the ack time)
  - an IR source model at a set position
  - per-frame detection probability, false weak dets and gyro
- `mean` follows the light: lit room 210, dark 12, our light on 150.
- Seeded RNG; every case runs with 20 seeds unless noted.

| Case | Setup | Expect |
|---|---|---|
| `camera_ldr_2s` | Night delay 2.0 s, day delay 1.5 s | `reacted`; all delays 2.0 ± 0.15 s; facts contain "2.0 s"; `echoes == 2`, L followed |
| `camera_day_6s` | Day delay 6 s (under `S_BASE`) | `reacted` |
| `camera_day_10s` | Day delay 10 s (longer than our light) | `steady` (documented failure); never `reacted` |
| `camera_night_14s` | Night delay 14 s | `none` (documented failure); never `reacted` |
| `remote_held` | On for the whole run | `steady`, 0 seeds `reacted` / `possible` |
| `remote_hand_timed` | On at lights-off + U(1.6, 2.4) s and held until our light comes on; off at our light on + U(0.2, 0.6); on at our light off + U(1.6, 2.4) (per review 1: a person counting to 2) | `reacted` in ≥ 95% of seeds (by design) |
| `remote_hand_sloppy` (per review 1) | As above, delays U(0.8, 3.0) | `reacted` only in seeds whose 3 delays are within the tolerance; every other seed is `possible` |
| `remote_random` (**Monte-Carlo, 500 seeds per model**) | Presses as a Poisson process: (rate 0.3/s, hold 0.3–3 s), (0.15/s, 0.3–4 s), (0.15/s, 0.3–6 s), (0.5/s, 0.3–2 s) (per review 1) | Each model: `reacted` ≤ 1% (≤ 5 runs), `possible` ≤ 10%. The measured rates are printed for RESULTS |
| `steady_plus_slow_camera` (per review 3) | Steady remote at (0.2, 0.3) and a camera with a 6 s night delay at (0.7, 0.6) | `reacted` at (0.7, 0.6): no dark window ends at `D_MIN` because of the steady glow |
| `seen_once_then_gone` (per review 4) | A glow on for 3 s in D1 only | `inconclusive` / `mixed`, never `none` |
| `blinker_1hz` | 0.5 s on / 0.5 s off | Never `reacted`; `inconclusive` or `steady` |
| `pulsed_remote_30pct` | Held, detected on only 30% of frames | `steady` (`HOLD_MS` keeps it present; no false `cameOn`) |
| `nothing` | No IR | `none`; copy never contains "no camera" |
| `glints_under_torch` | Strong white dets only while our light is on | `none` (no sites from light-on windows) |
| `lights_back_on` | Room lit 3 s into D2 | `inconclusive` / `not_dark` |
| `phone_moved` | Gyro 0.6 rad/s in D2 | `inconclusive` / `moved` |
| `weak_light` | Our light raises mean by 5; IR source steady | `steady`, `weakLight = true`, fact has "(weak)" |
| `two_sources` | Steady remote at (0.2, 0.3) and camera (2 s) at (0.7, 0.6) | `reacted`; site at (0.7, 0.6); `otherSteady = 1` |
| `already_dark` | Room dark at arming | Run skips `waitDark`; L `n/a`; camera → `possible` (capped, per review 1) |
| `exposure_moved` (per review 8) | `ex = 1` on 40% of D2's samples | D2 invalid → `inconclusive`; never `reacted` |
| `no_dark_timeout` | Room never goes dark | Run ends `no_dark` at 20 s; no `stim on` ever issued |
| `stopped_after_S1` | `abort('blur')` during D2 | `inconclusive` / `stopped`; the last actions are `stim off` then `finish` |
| `schedule_bounds` | Any | Every S lasts in [7.0, 8.5] s from its ack; D windows are within bounds; same seed gives same jitter; every action list ends with `stim off` before `finish` |
| `lights_off_timing` | Camera drop at t0, ALS lags 800 ms | `lightsOff.t` within 70 ms of t0, `source:'camera'` |
| `ready_timeout` (per review 12) | No `ready` event | `finish('error')` at 4 s; no `stim on` ever issued |
| `abort_after_done` (per review 12) | `abort('blur')` in `done` | No actions; the verdict is unchanged |
| `copy_honesty` | All bands and reasons | Title, body, facts and caption never match `/\bsafe\b|no (hidden )?cameras?|definitely|certain|proof(?! )|confirmed|recording|went off when/i` (except the fixed caption's "not proof"); every number in the body is in the verdict fields |
| `replay_real` (P1) | Each `tools/fixtures/dark/*.json` with a `"expect"` field | Band equals `expect` (skipped when there are none) |

Also run `npx tsc --noEmit`.

### 8b. Device tests (Pavan, A52s, release build)
Logs: `adb logcat -c && adb logcat -s GLINT_DARK:I ReactNativeJS:I AndroidRuntime:E`. Setup: room lights on a switch,
props at 1 m on a table, phone resting on a box (stable). **Remote (per review 16):** use a button that does nothing
(or a remote for a device that isn't in the room), and keep any TV out of its beam. A TV switching on is a light and
spoils the run.

| # | Test | Do | Log should show |
|---|---|---|---|
| D0 | Which camera sees the remote | Plain Infrared screen, dark room, TV remote held at 1 m: rear, then front | `GLINT_IR` strength. Pick the better camera. The mode follows `irCamera` (per review 13), so this only decides the default of `irCamera` (already `'front'`) and which mode the demo uses. Also note the remote's tint under locked AWB (review 15) |
| D1 | Remote held throughout (torch mode) | Start, lights off, hold the button the whole time | `verdict.band = "steady"`; D2/D3 `st: "startOn"`; `stimRise` ≥ 12 |
| D2 | **Remote timed by hand** (torch mode) | Count "one-and-two" after lights off, then press and hold; release the moment the torch lights; count "one-and-two" after it goes dark, then press and hold; same for cycle 2 | `"reacted"`, delays ≈ 2 s, spread ≤ 1.0 s (per review 1); screen shows "2.x s" |
| D3 | Remote untimed | Press and release at random, ignoring the light | Not `reacted` |
| D4 | Decoys only, no IR | Phone camera lenses, screws, keyboard, glasses at 0.5–1 m | `"none"`; `stat.nd` > 0 only while our light is on; no sites |
| D5 | Screen mode | Front camera, phone propped with the screen towards the remote at 40 cm, remote timed by hand | `ready.exp` and `ready.probe` (record them, per review 8); remote `top` strength ≥ 150 at the locked exposure; `stimMeasuredT − ack` ≤ 100 ms (per review 2); `dumpsys display` shows no brightness change during the run; `"reacted"` |
| D6 | Lights back on | Turn the lights on during D2 | `"inconclusive"`, reason `not_dark` |
| D7 | Moved | Pick the phone up during D2 | `"inconclusive"`, reason `moved` |
| D8 | Already dark | Lights off before Start | No `lightsOff` line; run starts at S1 |
| D9 | Cleanup | Back mid-S1; Home mid-S2; screen-off button mid-run; deny camera in system settings, then return | Torch off at once; `adb shell dumpsys media.camera \| grep -A2 "Device 0"` shows it not open after leaving; brightness back to auto (`dumpsys display \| grep mBrightness` returns to the system value); in screen mode the white panel is gone and the bars are back (per review 2); no `AndroidRuntime` errors |
| D10 | Timing | D2 with the log | `stim.lagMs` ≤ 300 ms (pipeline depth 8, per review 11); the first lit `mean` jump is **the ack frame itself** (lag 0), and only the frame before it may be partly lit (bleed); `stat.procP95` ≤ 25 ms, else stride 2 |
| D12 | Real night-vision camera (if one can be borrowed: baby monitor, shop CCTV, friend's Wi-Fi cam) | Torch mode at 1 m, then 2 m | **The only test that supports the pitch claim.** Record delays in docs/RESULTS.md; until then RESULTS says "not yet tested on a real night-vision camera" |

With "Save scans on this phone" on, each run writes a trace (P1). Pull it with
`adb pull /sdcard/Android/data/com.redstring.glintguard/files/dark/`, add `"expect": "<band>"` and copy it to
`tools/fixtures/dark/` so it is replayed in `npm test`. Pull only, never push into that folder (see the device-findings
note).

## 9. Files in implementation order, estimates, risks, later

Interfaces in §5 are frozen first, so steps 1–2, 3–5 and 6 can run in parallel.

| # | P | Files | Work | Est. |
|---|---|---|---|---|
Re-scoped per review 9. Feature #2 (docs/TWO_LIGHT.md) is due the same day, so the shared parts are built once:
`ScreenLight.kt` (TWO_LIGHT §4, plus `TlLight.FULL`) and the front-camera exposure helper (TWO_LIGHT's strategy plus
the image probe, §4.6). Whichever feature starts first builds them.

| # | P | Files | Work | Est. |
|---|---|---|---|---|
| 1 | P0 | `src/lib/darkTrigger/core.ts`, `index.ts`, `tools/fixtures/darkTrigger.mjs`, `tools/dark-trigger.test.mjs`, `package.json` (test script) | DT constants, windows, sites, classify, echo-based analyze, copy; simulated world; cases §8a | 1.5 h |
| 2 | P0 | `src/lib/darkTrigger/schedule.ts` (+ tests in the same file) | State machine, candidate-only early end, seeded jitter, ready timeout, abort invariant | 0.8 h |
| 3 | P0 | `IrDetector.kt` | `Det`, `lastDets` | 0.2 h |
| 4 | P0 | `DarkSession.kt`, `GlintCamera.kt`, `GlintView.kt`, `GlintModule.kt` | Dark mode, request, torch ack, exposure probe/lock (shared helper), `ex` flag, batching, `darkWindow` (torch), `darkScreen` → `ScreenLight`, `clockMs`, `darkLog`, cleanup | 1.8 h (+0.5 h if `ScreenLight` isn't built yet) |
| 5 | P0 | `modules/glint/src/Glint.types.ts`, `GlintModule.ts` | §5 | 0.2 h |
| 6 | P0 | `src/app/dark-trigger.tsx`, `src/app/infrared.tsx` (entry button), `src/app/_layout.tsx` | States, live ring (dark windows only), result facts. No new settings | 1.2 h |
| 7 | P0 | Build (background) + device tests D0–D10, tune §6.3, `graphify update .` | | 1.5 h |
| 8 | P1 | `LightProbe.kt` (log only), `writeDarkTrace`, fixtures replay | | 0.6 h |
| 9 | P1 | `src/lib/store.ts` (`light: Verdict & {at}`), `src/app/report.tsx` (one Row and one export line: "Lights-off test: {heading}"), docs/RESULTS.md, docs/PITCH.md (demo line "timing logic tested with a hand-timed IR remote"), docs/INNOVATION.md status | | 0.5 h |

P0 is about 7.2 h serial, or about 4 h with three agents in parallel after §5 is frozen. The mic (old step 10) and the
timeline strip moved to Later (Final).

**Risks and mitigations:**
1. **No real night-vision camera to test with.** The core claim can't be measured.
   - Mitigation: the simulated-world tests plus the hand-timed remote prove the timing pipeline.
   - Docs and pitch say exactly that.
   - Try to borrow any IR camera before the Final (D12).
2. **The rear camera's IR-cut filter hides the remote or a 940 nm LED.** D0 decides the default mode; screen mode is the
   fallback.
3. **The white screen is too weak to trip a real camera beyond about 0.5 m.**
   - Torch is the default.
   - The screen-mode copy says half a metre.
   - `OUR LIGHT REACHED IT` shows the measured rise.
4. **The front camera ignores manual exposure** (no MANUAL_SENSOR capability). The image probe detects this, and the
   `ae-lock` fallback locks with the lights on (per review 8).
5. **`IrDetector` on every frame is too slow.** Stride 2 is automatic; `HOLD_MS` still covers pulsed remotes at 15 Hz
   (p ≈ 0.87, tested).
6. **Real cameras' delays fall outside the windows** (day > 8.5 s, night > 12 s). These are documented failure cases;
   a "slow mode" is under Later.
7. **A photocell night light scores `reacted`.** The tint and size filters remove most; the caption names this
   look-alike.
8. **Brightness, keep-on or the torch left on after a crash or background.** Every exit goes through
   `stopDark` / `teardown`, the native background reset covers the rest, and the abort invariant is tested (D9 on the
   device).
9. **JS timer jitter or event lag.** Every measured time is a native timestamp; JS only decides when to switch.
10. **Prebuild for the mic recreates `android/`.** Removed from Round 2 entirely (per review 9).
11. **(per review 1)** **Chance coincidence.** The decision rule was tuned against a simplified prototype. The
    `remote_random` test is the authority, and the band thresholds are only loosened when that test still passes.

**Later (Final):**
- Mic click cue (cut from Round 2, per review 9; the old design is kept in §4.2).
- Timeline strip on the result (per review 9).
- Logging the Samsung `light_ir` ("WideIR ALS") sensor during runs. Could it see a camera's IR flood directly?
- Pulsing the torch during our-light windows (the scan burst [ON×4, OFF×4]) to watch IR switch *off* under the light in
  the unlit frames, giving the off-delay too.
- A slow mode with longer windows and 3 cycles, plus a likelihood score for long-delay cameras.
- A still frame from the last dark window with the ring on the result, and an evidence-pack export (INNOVATION #7).
- An AI explanation template for this result (`src/lib/explain`).
- Combining it with the two-light lens test on the same spot.
- Re-tuning exposure and guards on the iQOO 16 (`perFrame`, `FLASH_STATE` ack, screen brightness ramp).

---

## Review (corrections win)

Reviewed 2026-12-19 against `GlintCamera.kt`, `GlintView.kt`, `GlintModule.kt`, `IrDetector.kt`, `MotionTracker.kt`,
`Glint.types.ts`, `infrared.tsx`, `settings.ts`, `feedback.ts`, `controls.tsx`, docs/TWO_LIGHT.md, and read-only
`dumpsys media.camera / sensorservice / display` on the A52s. Where a correction changes an interface, threshold or flow,
the section above has been edited in place and marked "(per review N)". If anything above still disagrees with this
list, this list wins.

1. **BLOCKER: the decision rule lets a randomly pressed remote through far more often than the spec's own target.**
   - *Problem:*
     - S_k and R_k were scored as two "followed" transitions, but both come from a single observation: D_{k+1} after
       D_k ended on. S_k is never observed, because IR can't be judged while our light is on.
     - The adaptive early end (a window closes once a site has been on for 1.5 s) makes `endOn` and `AFTER_FRAC`
       almost free.
     - "Delays consistent" with only one delay was undefined.
     - The 1.5 s / 50% tolerance is loose.
   - *Evidence:* a simplified Monte-Carlo of §6.1–6.2 (30 fps, perfect detection, adaptive schedule, 1500–2000 runs per
     model, press rates 0.15–0.5/s, holds 0.3–6 s):
     - original rule: `reacted` 3.2–6.2%, `possible` 4–25%, against a target of ≤1% / ≤10%. The planned 500-seed test
       would fail.
     - required rule: ≤0.1% `reacted` and ≤9.3% `possible`.
   - *Required change (done in §6.2.5–7, §6.3, §8a, §8b D2):*
     - Count **echoes** (D_k ended on and D_{k+1} came on).
     - `reacted` = 2 echoes + L followed + the 3 delays consistent within max(1.0 s, 25%).
     - `possible` = 2 echoes, or 1 echo + L with consistent delays.
     - Fewer than 2 delays is not consistent.
     - `D_HOLD_ON` = 2.5 s.
     - An already-dark start is capped at `possible`.
     - The hand-timed fixture becomes U(1.6, 2.4) s, plus a sloppy variant, and `remote_random` runs 4 press models.
2. **BLOCKER: screen mode toggled the window brightness between 0 and 1, and the display ramps.**
   - *Problem:* the spec assumed a 100–300 ms ramp and a 350 ms guard.
   - *Evidence:*
     - `dumpsys display`: `mBrightnessRampFastIncrease=0.7058823` (per second), `USE_LONG_RAMP_RATE_FOR_NON_HBM=true`.
     - AOSP's DisplayPowerController animates window overrides at the fast rate, so a full-range change takes about
       1.4 s (not measured on screen).
     - The first second of every S would be dim, and the start of every D still lit, exactly where the "absent ≥ 0.5 s"
       test looks.
     - The JS panel plus two `requestAnimationFrame`s is also not a paint guarantee on Fabric, and it duplicates
       docs/TWO_LIGHT.md, which already specifies a native `ScreenLight.kt` with constant brightness.
   - *Required change (done in §3, §4.1, §4.2, §4.4, §4.5, §5, §6.3):*
     - Reuse `ScreenLight` with a new `TlLight.FULL`. Brightness stays 1.0 from arming to the end, and only the pixels
       switch black/white (OLED black is off).
     - The Choreographer time is the ack (`{kind:'screen'}`), the guard is 200 ms, and the bars are hidden.
     - Nothing is drawn on the panel during the run (no Stop button: at 1.0 any pixel is a light). Back stops the run.
3. **MAJOR: a steady glow anywhere in view cuts every dark window short.**
   - *Problem:* `siteOnMs` was "longest current present run, any site". A remote or IR lamp that is on from the start
     satisfies `D_HOLD_ON` at once, so D1, D2 and D3 all end at their minimum (3–4 s). A real camera with a 4–12 s night
     delay is then never seen coming back, and the two_sources case only passes because its camera is fast.
   - *Required change (done in §5, §6.1, §8a):* `candidateOnMs` counts only sites that were absent for ≥ guard +
     `MIN_GAP_MS` after the change. Add the test `steady_plus_slow_camera`.
4. **MAJOR: the band table has a hole that becomes "No infrared light seen" while IR was seen.**
   - *Problem:* a site with ≤ 1 followed transition and 0 contradictions (on in D1 only, one gap, and so on) matched no
     band. With "No sites → none" next to it, implementations fall through to `none`, which is a false statement.
   - *Required change (done in §6.2.7, §8a):* every seen site that matches no other band is `inconclusive` / `mixed`.
     `none` only means no sites at all. Add the test `seen_once_then_gone`.
5. **MAJOR: the copy claims an event that is never measured.**
   - *Problem:* "Its infrared went off when our light came on" and the fact `LIGHT 1 ON → IR OFF: yes`. IR is never
     judged during S, and §2 says so itself. We only see that it was absent after our light. A released remote looks
     the same.
   - *Required change (done in §3):*
     - The body says "after each of our 2 flashes it was off, then came back after {d1} s and {d2} s".
     - The facts are `OFF AFTER LIGHT k` and `BACK AFTER LIGHT k`.
     - `copy_honesty` also rejects "went off when".
6. **MAJOR: the distance guidance and the physics claim go further than the estimates allow.**
   - *Problem:*
     - The intro said "0.5 to 2 m". The spec's own estimate is 8–15 lux at 2 m, and the light needed to switch a camera
       back to day is higher than its night threshold (level hysteresis, and its own IR lighting its sensor).
     - Cameras that switch day/night from their own picture, not from a photoresistor (common in cheap Wi-Fi cameras),
       see our light as a small point and may not switch at all. The spec presented the reaction as what night-vision
       cameras do in general.
   - *Required change (done in §2, §3):*
     - The copy says "about 1 m" for the torch and "30–50 cm" for the screen, both stated as estimates.
     - New failure cases 8 (picture-based switching) and 9 (already dark).
     - The body says "Many night-vision cameras do this".
7. **MAJOR: the flow can't be done by one person as written.**
   - *Problem:*
     - The user was told to aim and "hold still for about 40 s" (screen mode: hold the screen towards the spot) **and**
       to turn the room lights off. A wall switch is rarely within reach of the spot being tested.
     - Hand-held for 30–75 s, tremor and drift push the site past `SITE_R` (0.08) and trip `moved`.
     - Haptic "ticks" are useless when nobody holds the phone, and on a resting phone they can shift it.
     - The run is up to about 75 s plus up to 20 s of waiting, not 40 s.
   - *Required change (done in §3, §6.1):*
     - The phone rests, leaned and aimed, in both modes. Start with the lights on; the user goes to the switch and stays
       out of the beam.
     - Voice at the start and the end only, no haptics at the switches, and "about a minute" in the copy.
8. **MAJOR: the `ae-lock` fallback and the manual-exposure check don't hold up.**
   - *Problem:*
     - With AE unlocked until lights-off + 1.2 s, AE raises the gain to the maximum in the dark (ISO up to 3627 at
       33 ms). The dark windows are then judged at a noisy, AE-chosen exposure against a `darkThr` / `LIT_*` level
       derived from the lights-on baseline, so windows can be flagged `lit` or flooded with weak dets, and L needed the
       extra `AE_SETTLE_MS` rule.
     - "Results echo the request ±25%" can't prove a LIMITED HAL without MANUAL_SENSOR honoured AE OFF: results can
       echo values that were ignored.
     - TWO_LIGHT already defines the front-camera exposure strategy, so there would be two diverging copies.
   - *Required change (done in §4.2, §4.6, §5, §6.2, §6.3, §7, §8):*
     - One shared exposure helper.
     - Rear: `manual` (MANUAL_SENSOR is confirmed).
     - Front: an image probe in arming (20 ms / ISO 800 against 2.5 ms / ISO 100; needs both the echo and a brightness
       ratio ≥ 3).
     - Otherwise AE converges at +2 EV (comp range ±20 × 0.1, from dumpsys) and is **locked before waitDark, with the
       lights on**.
     - A per-frame `ex` flag when exposure or ISO moves > 2%.
     - Remove `darkLockExposure`, `lockExposure`, `aeLock`, `AE_LOCK_AFTER_MS` and `AE_SETTLE_MS`.
     - If the remote is too weak at that locked exposure (D5), screen mode is not offered on this phone, and RESULTS
       says so.
9. **MAJOR: the scope doesn't fit, because feature #2 (two-light) ships the same day.**
   - *Problem:* P0 was 8 h serial before the two-light test, plus P2 mic work that needs a RECORD_AUDIO prebuild (it
     recreates `android/`) and a full build.
   - *Required change (done in §3, §4.2, §9, Later):*
     - Mic / `ClickDetector` / `darkListen` → Later (Final), not P2.
     - `LightProbe` → P1, log only, because the camera alone decides lights-off once exposure is fixed in every mode.
     - Timeline strip → Later.
     - No new settings (see 13).
     - `ScreenLight` and the exposure helper are built once for both features.
     - P0 is now about 7.2 h serial, or about 4 h in parallel.
10. **MINOR: the light-sensor facts are wrong.**
    - *Evidence:* `dumpsys sensorservice` shows `stk_stk31610` is `on-change`, `minDelay=0` (not a 200 ms sensor). The
      event log shows an event about every 160 ms with values smoothed over about 0.8 s. In screen mode the white panel
      also reaches it.
    - *Required change (done in the fact list and §4.2, §6.1, §6.3):* treat it as a step function, dark for ≥ 400 ms
      (not "2 samples"), read it only before the first stimulus, and never let it decide `lightsOff`.
11. **MINOR: the torch-ack expectation is impossible.**
    - *Evidence:* `android.request.pipelineMaxDepth = 8` on both cameras, so a new repeating request takes effect after
      in-flight frames, about 100–270 ms later. D10 required `lagMs ≤ 40 ms` and "first lit jump is the frame after the
      ack", which contradicts torch lag 0.
    - *Required change (done in §4.4, §8a, §8b D10):* `lagMs ≤ 300 ms`; the ack frame itself is the first lit frame. The
      fixture uses a 100–270 ms ack latency.
12. **MINOR: lifecycle gaps.**
    - *Problems:*
      - `startDark` returned true and then failed silently on the handler, so JS waited forever for `ready`.
      - `teardown`'s `busy` check only knows `metering` / `scanning`.
      - `stopDark → startPreview()` re-lights the torch if the view's `previewTorch` is true.
      - The front camera only supports `AF_MODE_OFF`.
      - Pushing `/guide` from the result blurs the screen, and `abort('blur')` must not rewrite a finished verdict.
    - *Required change (done in §3, §4.2, §4.7, §5, §6.3, §8a):*
      - Emit `stopped{error}`, plus a 4 s `READY_TIMEOUT_MS`.
      - Extend `busy` to the dark modes.
      - `previewTorch={false}` and `irDetect={false}` on this view.
      - `AF_MODE_OFF` when `afAvailableModes == [OFF]`.
      - `abort` does nothing after `done`.
      - Add the tests `ready_timeout` and `abort_after_done`.
13. **MINOR: there are two settings for the same camera.**
    - *Problem:* Infrared already has `irCamera` (default `'front'`). The new `darkMode` (default `'torch'`) means that
      entering from the front-camera Infrared screen silently opens the rear camera, and D0's outcome has to be set in
      two places.
    - *Required change (done in §3, §8b D0):* the mode follows `irCamera` (`back` → torch, `front` → screen); the intro
      `Tabs` write `irCamera`; no `darkMode`.
14. **MINOR: D1 contradicts the stated failure limit.**
    - *Problem:* `D1_IDLE` (8 s) ended D1 when nothing had been seen, so a night delay of 8–12 s was missed although §2
      promised up to 12 s.
    - *Required change (done in §2, §6.1, §6.3):* remove `D1_IDLE`; D1 runs to `D1_MAX` (12 s) unless a candidate has
      been on for `D_HOLD_ON`.
15. **MINOR: torch glints in the live ring, and the tint under locked AWB.**
    - *Problems:*
      - The live ring was drawn "while a site is present", including during S, where the torch makes glints that pass
        `IrDetector`.
      - AWB is locked under the room light, while the tint test was tuned with auto AWB in the dark. A cool or warm lock
        can push a remote's colour outside `purple` / `white`, and then it is dropped.
    - *Required change (done in §3, §4.6, §8b D0):* draw the ring only in dark windows outside the guards; log the top
      det's tint; check the remote's tint in D0/D2; fall back to `AWB_MODE_DAYLIGHT`.
16. **MINOR: device-test hygiene and the `none` copy.**
    - *Problems:*
      - A TV remote held for 30 s at a TV switches it on: a light source that spoils the run as `not_dark`.
      - "Nothing glowed in infrared" says more than this phone's camera can see (940 nm).
    - *Required change (done in §8b, §3):* use a button that does nothing, or a remote for a device that isn't in the
      room; the copy says "Nothing glowed that this phone's camera can see".
17. **MINOR: "validated" overclaims.**
    - *Problem:* the simulated world and a hand-timed remote test the timing logic, not the detection of cameras.
    - *Required change (done in §1, §9):* the pitch and RESULTS say "timing logic tested on simulated cameras and a
      hand-timed remote; not yet tried on a real night-vision camera". Any false-reaction rate is quoted together with
      its press models, and only the figure from `remote_random`.
18. **MINOR: `OUR LIGHT REACHED IT` names the wrong quantity.**
    - *Problem:* the number is the scene brightness the phone camera saw, not the light at the target's sensor. In
      torch mode it is also clipped by saturation.
    - *Required change (done in §3):* rename it `OUR LIGHT ON THE SCENE` and explain it in the fact's caption.

Checked and confirmed as written:
- Both cameras: `timestampSource` REALTIME, `PER_FRAME_CONTROL`, `aeLockAvailable` TRUE.
- Front camera: AE modes [OFF, ON], no flash, no MANUAL_SENSOR.
- Rear camera: MANUAL_SENSOR and a flash.
- `IrDetector` already rejects coloured LEDs and large areas, and works on `sceneMean` from 4×4 max-pooled cells.
- The existing screens open and close the camera via `useFocusEffect` → `active`, so a pushed sub-screen that owns its
  own `GlintCameraView` follows the same pattern as `find.tsx`.
- The proximity sensor is the non-optical "Ear Hover (ProToS)", so the phone has no front IR emitter to confuse the
  front camera.
