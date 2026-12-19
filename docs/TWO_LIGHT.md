# Two-light lens test: spec (2026-12-19)

INNOVATION.md idea #2, changed to fit the phone's layout. The torch is on the back of the phone and the screen is on the front, so
"torch frame vs bright-screen frame" can't be done with one camera. This version uses the **front camera** and two lights drawn
on the **screen itself**: a **near band** right next to the punch-hole camera, a **far band** at the bottom edge, and an all-black
**dark** frame. It runs several cycles with the exposure locked.

Everything below comes from the code as it stands and from read-only `adb` queries on the A52s (RZCR905C88K), run on 2026-12-19.
Every threshold is a starting value that **has not been measured yet**. Section 8 lists the device tests that set them.

---

## 1. Goal and honest claim

The test checks whether a small reflection sends light back mostly toward the light right beside the camera, which is how a
lens behaves, or reflects both lights, which is how glass, metal, gloss and matte surfaces behave. It only compares two lights.
It doesn't find cameras on its own, and it can't tell which reflection was the spot the rear-camera scan flagged.

**The result screen may say:**
- "Behaves like a lens"
- "Shiny surface"
- "Unclear"
- "Not seen"
- "Glows on its own"

Each label comes with the measured far/near ratio, the number of cycles that agreed, the size, and the two crops side by side at
the **same brightness scale**.

**It must never say:**
- "camera found", "confirmed", "safe", "no camera" or "definitely"
- any accuracy figure until docs/RESULTS.md has one

Every result screen carries this caveat: *"A reflection test can't prove a camera is there, or that a room is safe."*

## 2. Physics, why it separates a camera from look-alikes, and known failures

**Geometry measured on the A52s:**
- `wm size` 1080×2400, `dumpsys display`: xdpi 409.4, ydpi 406.4, so the active area is **67.0 × 150.0 mm** and the scale is 16.0 px/mm.
- Cutout `boundingRect (512,0)-(568,88)`. The cutout spec is a circle of r = 9.9 dp at 2.8125 px/dp, so the **front lens centre is at
  (540, 60) px, r ≈ 28 px**: 3.75 mm below the top edge, centred horizontally.
- HDR caps report 500 nits max. Samsung's power request shows `maxBrightness=0.8`, so the real full-white level under a window
  override is probably about 350–450 nits. **We haven't measured it.**

| Light | Where (A52s px) | Light offset from the front lens | Angle at 20 / 30 / 40 cm |
|---|---|---|---|
| NEAR band | x 140–940, y 0–252, minus a black disc r = 64 px (4 mm) around (540, 60) | 4–28 mm, about 13 mm area-weighted | ~3.7° / 2.5° / 1.9° |
| FAR band | the NEAR mask flipped vertically: y 2148–2400, minus a disc at (540, 2340) | 133–146 mm | ~34.6° / 24.7° / 19.0° |
| Rear torch (object scan, for comparison) | ~1–2 cm from the main lens (estimated from the layout, not measured) | 10–20 mm | ~1.9–3.8° at 30 cm |

So the near band roughly reproduces the torch-to-lens offset that already finds lenses in the object scan (docs/RESULTS.md). The
far band is 7–10× further off-axis. Both bands have identical shape and area, about 735 mm², so they emit the same light.

**Why a lens differs (three mechanisms):**
1. **Cat's-eye retroreflection.** A lens focuses light onto the sensor and the return goes back out along nearly the same path.
   *(per review 22)* The sharp core of the return lands within about one entrance-pupil diameter (≤ 1–2 mm for phone and pinhole
   lenses) of each source point, so it falls inside the 4 mm keep-out and never reaches the front lens. What the front camera
   sees is the wider halo (sensor and microlens scatter, defocus), which is the same thing the rear torch scan relies on at
   10–20 mm. Under the NEAR light some halo comes back. Under the FAR light (19–35° off-axis) it's essentially gone.
2. **Flat windows** (cover glass, IR-cut filter) facing the phone act like small mirrors. The camera only sees the light whose
   mirror direction comes back to it. A window facing the phone within ~2° reflects the near band and never the far band. Same
   signature: near only.
3. **Curved gloss** (screw heads, keycap edges, spectacle lenses, chrome) shows a highlight under **both** lights, but the
   highlight **moves**. *(per review 1)* The normal that reflects the light into the camera turns by half the change in light
   angle, so the highlight moves R × Δα/2 along the surface, with Δα = 31° / 22.5° / 17° at 20 / 30 / 40 cm. In work px
   (focal 472):

   | Radius R | 20 cm | 30 cm | 40 cm |
   |---|---|---|---|
   | 3 mm (screw head) | 1.9 | 0.9 | 0.5 |
   | 5 mm | 3.2 | 1.5 | 0.9 |
   | 10 mm (pen, bottle cap) | 6.4 | 3.1 | 1.8 |
   | 25 mm (doorknob, spoon) | 16 | 7.7 | 4.5 |

   A ±2 px search only covers R ≤ 3 mm. The far highlight is therefore searched in a **strip along the phone's long axis**,
   because both bands sit on that axis, so the shift direction is fixed in image coordinates. The strip is ±24 work px long
   and ±2 px wide (section 6). Matte surfaces brighten under both lights by a smooth, local factor *g*, which is measured from
   a ring around each spot.
4. **Emitters** (LEDs, screens, a TV remote held on, IR LEDs of a night-vision camera, which the front camera sees) are bright
   in the **dark** frame as well. *(per review 4)* A steady emitter is removed by the dark subtraction, so it never becomes a
   near candidate. Emitters are therefore found separately from the dark frame and listed as "Glows on its own", never judged
   as lens or shiny.

**Why the source power mostly cancels out:** the exposure is locked after metering under the near band. In a dark room, the
contrast of a return against its surroundings then depends on geometry, not on how bright the light is. What does depend on
the light is noise and room light.

The band is about 0.3 cd (735 mm² × ~400 nits). A phone torch is roughly 20–50 cd on-axis (typical, not measured), so the band is
about 6–7 stops dimmer. It gives about 8 / 3.7 / 2 lux at 20 / 30 / 40 cm. **Working distance: 20–40 cm, in a dim or dark room.**

- Closer than 20 cm: the near band is too far off-axis (more than 4°), and the fixed-focus front lens blurs too much. Hyperfocal
  is 0.477 dioptre, so the blur is about 6 px at 25 cm and 10 px at 15 cm, full-res.
- Further than 40 cm: the camera is at ISO 3627 and 33 ms and it gets noisy.

This range goes into the on-screen copy.

**Known failure cases** (put them in the copy or in Later):
- A lens that faces away from the phone by more than a few degrees returns neither light, so it shows as "Not seen" (or "Shiny"
  if its housing glints). The test is only as good as the aim.
- **False "lens":** small flat shiny facets facing the screen squarely (sequins, watch glass, glossy stickers), eyes (people and
  pets are true cat's-eyes), and retroreflective tape or reflectors. The copy names these.
- A pinhole behind dark, IR-transparent plastic (smoke-detector style) may return too little visible light, so it shows as
  "Not seen".
- Room light that is too strong (the screen is weak), or a scene that is too far away. The test detects both and stops.
- Bright pixels next to the punch-hole can leak into the front camera through the cover glass (flare). Mitigations: a 4 mm black
  keep-out, local top-hat subtraction, and the T0 measurement.
- Dynamic tone mapping or HDR in the Samsung ISP can change gain between frames even with AE locked. The test checks exposure and
  ISO per frame and that cycles agree, and reads the luma as linear through a fixed 2.2-gamma LUT (an approximation).
- LCD phones: black isn't black, so the dark frame is contaminated. The A52s and iQOO 16 are AMOLED.
- Battery saver, Extra dim, or Eye comfort lower or tint the light. The scene-light check catches a too-weak result.

## 3. User flow

**Navigation:**
- New route `src/app/twolight.tsx`, registered in `_layout.tsx` as `<Stack.Screen name="twolight" options={{ animation: 'slide_from_right' }} />`.
- **No new mode tab.** Five tabs at 64 dp plus padding are 440 dp, which doesn't fit 393 dp, and this is a follow-up check, not a
  scan mode. `ModeTabs` is unchanged.
- **Entry points:**
  1. `spot.tsx`: a `TextButton` "Check with two lights" (tone `focus`, icon `twoLight`), placed under the save row and above
     "What to do if it looks like a camera". It calls `store.setTwoLightRef({ crop: spot.cropLit, title: \`Spot ${n} · ${title}\` })`
     and then `router.push({ pathname: '/twolight', params: { from: 'spot' } })`.
  2. `report.tsx`, under "Not checked yet": a `Row title="Two-light lens test"` with subtitle "Front camera and screen, 20–40 cm"
     and trailing `<TextButton label="Check" onPress={() => router.push('/twolight')} />`. After a test, the row moves up with
     the last verdict as its subtitle (for example "1 behaves like a lens"), using `store.twoLight`.
- **New icon** `twoLight` in `src/ui/Icon.tsx`, using the same 24 dp grid and 2 dp stroke:
  `['M7 3h10a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z', 'M9.5 6h5', 'M9.5 18h5']` (a phone with a top bar and a bottom bar).
- **Permissions:** CAMERA only, already asked by `useCameraPermission()` on the camera screens. If it's denied, the existing
  no-camera behaviour applies. Nothing else is needed:
  - no microphone
  - no WRITE_SETTINGS, because window brightness needs no permission
  - **no app.json change and no prebuild**

**Screen states** (`type Phase = 'intro' | 'aim' | 'running' | 'analysing' | 'result' | 'failed'`). The UI is the existing dark kit
only: `TopBar`, `Txt`, `PrimaryButton`, `TextButton`, `Tag`, `Ring`, `CameraStage`, the `Fact` grid copied from `spot.tsx`, and
`C`/`T` tokens. It is flat: no gradients and no glows.

**intro**
- TopBar: back. Title `Two-light test`.
- Heading: **Does it reflect like a lens?**
- Body: "Your screen lights the object twice: from a band next to the front camera, then from the bottom of the screen. A lens sends light back toward the light beside it, so it shows under the first light and fades under the second. Shiny things show under both."
- Three steps, each with a `T.label` tag and a caption:
  - `TURN THE LIGHTS OFF`: "The screen is a weak light. A dark room works best."
  - `20–40 CM AWAY`: "Hold the screen facing the object, about a hand-span away."
  - `HOLD STILL FOR ABOUT 10 SECONDS` *(per review 20)*: "You won't see the screen. Hold the phone by its sides and keep your
    fingers off the top and bottom of the screen." Then one line chosen from the settings: voice on → "GlintGuard speaks when
    it starts and when it's done."; voice off, vibration on → "Your phone vibrates when it's done."; both off → "Turn on voice
    in Settings to hear when it starts and ends."
- Only when `from=spot`: a 72 dp thumbnail of `store.twoLightRef.crop` with `Tag` "YOUR SPOT · REAR CAMERA", and the caption
  "Found with the rear camera. This test uses the front camera, so point the screen at the same object. It checks everything in front of the screen and can't tell which reflection was your spot."
- `PrimaryButton` "Continue" moves to aim.

**aim**
- `CameraStage` with `<GlintCameraView facing="front" active={focused} />`, using the existing default (mirrored) preview.
  *(per review 19)* There is no `mirrorPreview` prop. The user can only see this preview while the screen faces them, so it is
  a selfie view that shows the camera is on. It is not an aiming tool.
- Right of the TopBar: `Tag` "FRONT CAMERA".
- Rail `bodyStrong`: "Press start, then turn the screen to face the object, 20–40 cm away." Caption: "Lights off works best."
- `Shutter mode="start" label="Start two-light test"` calls `cam.startTwoLight({...})`, and the phase becomes running.

**running**
- The native `ScreenLight` overlay covers the whole display: system bars are hidden and it draws into the cutout area. JS draws
  nothing new, so no re-renders.
- `BackHandler` calls `cancelTwoLight()` and returns to aim.
- Spoken prompts (`feedback.say`) and haptics:
  - Countdown start: "Turn the screen to face the object, a hand-span away. Hold still." plus `feedback.tick()` at 3, 2 and 1 s
    (native `phase:'countdown'` events).
  - **No haptics after the countdown**: vibration would shake the frames.
  - `steady === false` during cycles: "Hold still."
  - If the test stops early: the heading of the failure (see below).

**analysing**
- Rail: `ActivityIndicator` and "Comparing the two lights…". `feedback.done()` (capture is over, so vibration is fine).

**result**
- TopBar: close. Title `Two-light test`.
- Heading and body come from `decideTest()` (section 6). Copy:
  - lens: **Behaves like a lens**. "{n} spot{s} lit up under the light next to the camera and faded under the far light. Lenses reflect like that. So do eyes, cat's-eye reflectors, reflective tape, and small flat shiny bits facing the screen." *(per review 21)*
  - unclear: **Unclear**. "Something reflected, but not clearly one way or the other. Move a little closer and run it again."
  - shiny: **Shiny surface**. "What lit up stayed bright under both lights. Glass, metal and glossy plastic reflect like that. A lens facing away from the screen won't show here."
  - glows *(per review 4)*: **Something glows on its own**. "{n} light{s} stayed bright with the screen dark: an LED, a screen, or a reflection of another light. Night-vision cameras use infrared LEDs, so check it on the Infrared screen." The action is `TextButton "Open Infrared" icon infrared`, which goes to `/infrared`.
  - not_seen: **Not seen**. "Nothing lit up under the near light. A lens facing away, behind dark plastic, or more than 40 cm away can be missed." When `sceneLift < 1.5` *(per review 11)* it adds: "The screen light barely reached anything. Move closer if the object was further than 40 cm."
- Overview: the near-light image (upright, un-mirrored), drawn width-fit at 3:4, with a numbered `Ring` per shown spot (solid for lens,
  hollow for the others).
- One block per spot, in the order lens, unclear, shiny, then glows last. At most 6 spots.
  - `Tag` with the number and band label.
  - Two 160 dp square crops side by side, tagged `NEAR LIGHT` and `FAR LIGHT`.
  - A `Fact` grid:
    - `FAR ÷ NEAR` "18%"
    - `CYCLES` "4 / 4 AGREE"
    - `NEAR RETURN` "+34"
    - `SIZE` "12 PX"
    - `SCREEN DARK` "2"
  - One reason sentence (section 6).
- Caption, always: "A reflection test can't prove a camera is there, or that a room is safe."
- Footer `T.mono`: "{valid} of {cycles} cycles used · exposure {locked|manual} · display delay {latencyMs} ms"
- Actions: `TextButton "Run again" icon rescan` goes back to aim. `PrimaryButton "Done"` calls `router.back()`.
- Spoken prompts:
  - lens: "Done. One spot behaves like a lens." (or "{n} spots behave like a lens.")
  - unclear: "Done. The result is unclear."
  - shiny: "Done. Only shiny surfaces."
  - glows: "Done. Something glows on its own." *(per review 4)*
  - not_seen: "Done. Nothing lit up."

**failed** (`ok:false`): heading, body and spoken prompt per reason. "Try again" goes back to aim.

| reason | Heading | Body | Spoken |
|---|---|---|---|
| too_bright | Too bright for the screen light | Room light drowned out the screen. Turn the lights off or close the curtains, then try again. | Too bright. Turn the lights off. |
| too_far | *(per review 11: no longer a failure. Low scene light is a hint on the not_seen result, see above)* | | |
| covered *(per review 2)* | The bottom of the screen seemed covered | The far light hardly reached the object. Hold the phone by its sides, keep your fingers off the screen, then try again. | Keep your fingers off the screen and try again. |
| moved | The phone moved too much | Rest your elbows or prop the phone on something, then try again. | Hold still and try again. |
| timing *(per review 17)* | The test didn't get clean pictures | The screen and camera fell out of step. Try again. | Something went wrong. Try again. |
| exposure | The camera kept adjusting itself | This phone's front camera wouldn't hold its exposure. Try again. If it keeps happening, this test doesn't work on this phone. | The camera wouldn't hold still. |
| camera | Camera stopped | `message` from native | Camera stopped. |
| no_front_camera *(per review 17)* | No front camera | This test needs a front camera, and this phone doesn't have one. | This phone has no front camera. |
| cancelled | (back to aim, silent) | | |

## 4. Native design (modules/glint, Kotlin)

### Why the bands are drawn natively, not in JS
A JS state change goes through a React render, a Fabric commit and the next UI frame. That adds a variable 1–3 frames (17–50 ms),
plus stalls from GC, TTS or console logging, and there's no reliable record of when the pixels changed. A native `View` driven by
`Choreographer` gets invalidated in the same frame callback and **records the vsync time of every change**, and the camera thread
reads those times. JS only starts and cancels the test.

### New: `ScreenLight.kt` (main thread only)
```kotlin
enum class TlLight { BLACK, NEAR, FAR }
data class TlGeometry(val w: Int, val h: Int, val camX: Float, val camY: Float, val pxPerMm: Float,
                      val halfWidthPx: Float, val depthPx: Float, val keepOutPx: Float, val fromCutout: Boolean)
/** tNs is in the camera timebase (elapsedRealtimeNanos). */
data class TlChange(val step: Int, val light: TlLight, val tNs: Long)

class ScreenLight(private val activity: Activity) {
  val changes = java.util.concurrent.ConcurrentLinkedQueue<TlChange>() // polled by the camera thread
  @Volatile var gen = 0; private set                      // (per review 7) bumped by show() and hide()
  fun show(o: GlintCamera.TwoLightOptions): TlGeometry   // add panel, save + set window attrs, BLACK
  fun hold(light: TlLight, myGen: Int)                    // (per review 7) countdown BLACK, meter/lock NEAR: open-ended
  fun run(steps: List<TlStep>, myGen: Int, onFinished: () -> Unit) // Choreographer-timed SYNC + cycles; no-op if gen moved
  fun finishSequence(myGen: Int)                          // BLACK at the next vsync, then onFinished (never after hide)
  fun hide()                                              // idempotent: remove panel, restore window attrs, gen++
}
private class LightPanel(ctx: Context, val g: TlGeometry) : View(ctx) { var light = TlLight.BLACK /* onDraw: black, then white mask */ }
```

**show():**
- Saves `window.attributes.screenBrightness`, `layoutInDisplayCutoutMode`, the `FLAG_KEEP_SCREEN_ON` bit and the bar state.
- Sets `screenBrightness = 1f` (BRIGHTNESS_OVERRIDE_FULL), `layoutInDisplayCutoutMode = ALWAYS` (API 30+, else `SHORT_EDGES`)
  and `FLAG_KEEP_SCREEN_ON`.
- `WindowCompat.getInsetsController(window, decor).hide(systemBars())` with `BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE`, so a swipe
  still reaches Back.
- Adds a `LightPanel` with MATCH_PARENT to `window.decorView as ViewGroup`, with high elevation and a touch listener that consumes
  touches. Touches don't cancel the test, because the user's fingers are on the phone; Back does.
- **Brightness stays constant for the whole test.** Only the content changes, which is instant on OLED. The brightness ramp
  happens during the 3 s countdown.
- *(per review 15)* It pins the refresh rate. It saves `preferredDisplayModeId` and sets it to the highest-refresh mode of
  `display.supportedModes` with the current resolution. On the A52s that's 120 Hz: `refresh_rate_mode` is 2 (adaptive), so
  the panel otherwise drops to 60 Hz. The pinned mode and `display.refreshRate` are logged in `start`.
- *(per review 13)* Window brightness, keep-on, the bars, cutout mode and the display mode are saved and restored by one shared
  helper, `WindowLight.acquire(owner) / release(owner)`, which Dark Trigger's `darkWindow` uses too. Only the owner that saved a
  value restores it.
- *(per review 26)* Hiding the bars changes the window insets, so `useSafeAreaInsets` consumers re-render once at show and once
  at hide. That's harmless. twolight.tsx must not call `setState` while running: progress goes into refs and speech only.

**Geometry:**
- `decorView.rootWindowInsets.displayCutout?.boundingRects`: take the rect with the smallest `top`. Then
  `camX = rect.exactCenterX()` and `camY = rect.bottom - rect.width() / 2f`. On the A52s that gives (540, 60).
- Subtract `panel.getLocationOnScreen()`.
- `pxPerMm = displayMetrics.ydpi / 25.4` (16.0). If ydpi is outside 200–700, use `densityDpi`.
- No cutout: `camX = w/2`, `camY = 3.5 mm`, `fromCutout = false` (logged).
- Defaults: `halfWidthMm 25`, `depthMm 12` (below the lens centre), `keepOutMm 4`.
- NEAR draws a white rect `[camX-hw, 0, camX+hw, camY+depth]`, then a black circle `(camX, camY, keepOut)`. FAR draws the same
  mask flipped vertically (`y → h-y`). Colours `#FFFFFF` on `#000000`. No anti-aliasing is needed.

**run():**
- A `Choreographer.FrameCallback` is reposted every frame while the sequence runs. In `doFrame(frameTimeNanos)`:
  - If `frameTimeNanos >= dueNs - 2ms`, switch to the next step: set `panel.light` and call `invalidate()`. The view is drawn in
    this same frame's traversal.
  - Record `TlChange(step, light, frameTimeNanos + (SystemClock.elapsedRealtimeNanos() - System.nanoTime()))`, with the offset
    sampled in every callback.
  - Then `dueNs = frameTimeNanos + hold`.
- Display latency after the vsync (compositing and scan-out, roughly 2–3 vsyncs) is **not guessed**. It is measured from the
  luma in the SYNC phase (below).
- *(per review 7)* The flow is a handshake, not one fixed plan, because metering takes a variable time. `show()` → `hold(BLACK)`
  for the countdown → the camera thread posts `hold(NEAR)` for meter/lock → once locked, it posts `run(sync + cycles)`. Every
  callback checks `myGen == gen`, so after `hide()` nothing runs, and `onFinished` never fires after a cancel.

**hide()** restores every saved attribute and shows the bars again. It's safe to call more than once and from any trigger (posted to main).

### Exposure (front camera 1 on the A52s, from `dumpsys media.camera`)

| Property | Value | What it means |
|---|---|---|
| Hardware level | LIMITED | |
| `sync.maxLatency` | PER_FRAME_CONTROL | |
| `aeLockAvailable` | TRUE | |
| `awbLockAvailable` | TRUE | |
| Capabilities | BACKWARD_COMPATIBLE, CONSTRAINED_HIGH_SPEED_VIDEO, RAW, READ_SENSOR_SETTINGS, BURST_CAPTURE | **No MANUAL_SENSOR** |
| `aeAvailableModes` | [0 OFF, 1 ON] | |
| Request keys | include `sensor.exposureTime`, `sensitivity`, `frameDuration` | Manual exposure is listed but not advertised |
| Exposure range | 99.9 µs – 279 ms | |
| ISO range | 37–3627 | |
| FPS ranges | (30,30) and others | |
| `afAvailableModes` | [0] | Fixed focus, `minimumFocusDistance 0`, hyperfocal 0.477 D |
| Focal length | 3.72 mm, sensor 5.04 × 3.78 mm | ≈ 945 px focal at 1280 wide, ≈ 68° horizontal FOV |
| `sensor.orientation` | 270 | |
| `timestampSource` | **REALTIME** | |
| Rolling-shutter skew | not in the result keys | |
| Edge modes | 0, 1, 2 | |
| Noise-reduction modes | 0–3 | |
| Tonemap modes | 0, 1, 2 | |

The app picks camera "1": `cameraIdList` is 0–3, and "1" is the first front camera.

**Strategy, in this order:**
1. `MANUAL_SENSOR` is advertised (for example on the iQOO 16): AE OFF with the metered exposure and ISO. Mode `manual`.
2. Otherwise `aeLockAvailable`: meter, then `CONTROL_AE_LOCK=true` and `CONTROL_AWB_LOCK=true`. Mode `aeLock`. **This is the A52s path.**
3. ~~Fallback to AE OFF (`manualUnadvertised`)~~ *(per review 12: cut to Later. Only build it if T0 shows `held:false`)*.
4. Otherwise fail with `exposure`.

**Every frame** (READ_SENSOR_SETTINGS gives `SENSOR_EXPOSURE_TIME` and `SENSOR_SENSITIVITY` in the results): if either moved more
than 2% from the locked value, the frame's cycle is invalid ("expMoved"). *(per review 8)* The same goes for
`CONTROL_POST_RAW_SENSITIVITY_BOOST`. The A52s front lists `postRawSensitivityBoostRange [100, 3199]`, and the key is in both
the request and the result keys. That's up to 32× digital gain that exposure/ISO alone don't show. In the `manual` path the
request sets the boost to the metered value; without it, the default 100 would make the run darker than metered.

**Request settings:**
- FPS (30,30), so the frame duration is 33.3 ms.
- `AF_MODE_OFF` when `afAvailableModes == [OFF]` (startPreview's CONTINUOUS_PICTURE isn't supported on this camera).
  *(per review 24)* On an autofocus front camera (iQOO 16, maybe), trigger AF once during metering, then use `AF_MODE_AUTO`
  (locked) like the scan does, so the lens can't hunt between steps.
- `EDGE_MODE_OFF`: no sharpening halos in the top-hat.
- *(per review 9)* `NOISE_REDUCTION_MODE_OFF` (modes 0–3 listed). Averaging 5–7 frames per step replaces spatial NR, and OFF
  removes any temporal blending that would carry one light's residue into the next step.
- *(per review 9)* `TONEMAP_MODE_CONTRAST_CURVE` (mode 0 listed, `maxCurvePoints` 64) with the linear curve `[0,0, 1,1]` on all
  three channels. If the result echoes `TONEMAP_MODE == 0`, the work image is used linearly (identity LUT). Otherwise it falls
  back to the 2.2 LUT. `tonemap:"linear"|"lut22"` is logged in `start` and in the result. All lin thresholds are re-tuned in T0
  for whichever curve is in use.
- *(per review 9)* `CONTROL_VIDEO_STABILIZATION_MODE_OFF` (modes 0, 1 listed).
- *(per review 14)* The two-light requests target **only the ImageReader**, not the preview surface, so the TextureView under the
  panel stops redrawing at 30 Hz during the timed sequence. `startPreview()` restores it.
- AE compensation −1 EV (−10 steps of 0.1) during metering, so returns don't clip. That's the same −1 EV bias as the scan.
- Metering runs with the NEAR band on. It locks when `AE_STATE == CONVERGED` at least 400 ms after the first NEAR change, or at
  1500 ms.

### Timeline, steps and frame margins
- **Countdown** (BLACK panel): 3000 ms.
- **Meter** (NEAR): ≤ 1.5 s.
- **Lock** (NEAR): ≤ 0.5 s.
- **SYNC**: BLACK 300 → NEAR 300 → BLACK 500 ms. The 500 ms gap lets the SYNC frames arrive before the latency is fitted.
- **Cycles**:
  - Each cycle runs **NEAR 300 · DARK 233 · FAR 300 · DARK 233 ms** (1.07 s). Odd cycles start with FAR instead (F D N D),
    so hand drift or exposure drift doesn't always favour the same light.
  - *(per review 23)* Each cycle's dark steps get a random extra 0–60 ms (logged per step), so a light that blinks at about
    1 Hz can't phase-lock with the NEAR steps. The two dark steps are summed **separately** (D1, D2, +0.6 MB per cycle).
  - It stops once 4 cycles are valid (`targetCycles`), or after `maxCycles` 6.
  - Typical total after Start: 3 + 1.2 + 1.1 + 4.3 ≈ 9.6 s (≈ 6.6 s after the countdown). With up to 6 cycles and the jittered dark steps it is 6.6–9.5 s after the countdown, so the copy says "about 10 seconds" (per review 20).

**What counts as a clean frame:**
- Frame span = `[ts, ts + skew + E]`, where `ts = SENSOR_TIMESTAMP`, the start of the first row's exposure in REALTIME, so it's
  directly comparable with `TlChange.tNs`. `E` is the locked exposure (≤ 33 ms). `skew = SENSOR_ROLLING_SHUTTER_SKEW` when reported,
  else 30 ms.
- A frame belongs to step *i* only if `ts - M ≥ c_i + L` and `ts + skew + E + M ≤ c_i + hold_i + L`, with margin **M = 12 ms**
  (vsync jitter ±8.3 ms at 120 Hz, plus OLED scan-out). The planned `hold_i` is a safe upper bound: Choreographer can only be
  late, never early. *(per review 15)* M is 12 ms only when the pinned mode is ≥ 110 Hz. Otherwise it's 20 ms: at 60 Hz one
  vsync is 16.7 ms, and the panel scan puts the bottom (FAR) band up to ~15 ms after the top.
- *(per review 6)* A frame is accumulated only if `motion.speed ≤ 0.15 rad/s`, the same value as the scan's `stableRadPerSec`
  that is known to work on this phone. At 0.35 rad/s a 33 ms frame smears by ~5.5 work px. Frames that fail this are counted
  as `shaky` (they're not a cycle failure on their own).
- That gives about 7 clean frames per 300 ms lit step and 5 per 233 ms dark step. Every lit step is bracketed by dark steps, so
  NEAR and FAR frames can never be confused, which would take a 233 ms error.
- *(per review 15)* There's one search range for every phone, L = −60…200 ms (REALTIME) or −100…250 ms (UNKNOWN). Some HALs
  stamp the start of readout rather than the start of exposure, which makes the effective L negative.

**Latency fit (`L`) from SYNC:**
- For L over the range above in 4 ms steps, label the SYNC frames, then compute
  `contrast(L) = mean(clean NEAR meanLin) − mean(clean DARK meanLin)`. Each mean needs ≥ 2 frames.
- Take the **middle of the plateau** where the contrast is within 2% of the maximum.
- *(per review 11)* If the maximum contrast is under 1.5 lin, which happens with a small dark object against a far background
  (the main target), the test does **not** stop. It uses the device default `L` stored in prefs (`tl_L_<model>_<hz>`, written
  by any run whose SYNC contrast was ≥ 3 lin, with T0 seeding it). It sets M = 20 ms, skips the per-frame luma check, and logs
  `L_source:"default"`. Without a stored default it fails with `timing`.
- *(per review 9)* The **step response** is checked in SYNC. If the first clean DARK frame after NEAR is above the later DARK
  frames by more than 5% of the contrast (residue from temporal processing), every step drops one more frame at its start.
  This is logged as `tail`.
- *(per review 16)* After the cycles, `contrast(L)` is fitted again on the cycle frames' `meanLin` (N vs D) and logged as
  `L_cycles`. If it differs from the L in use by more than M, the test fails with `timing`, because the labels can't be trusted.
- Early stop, before the cycles:
  - `too_bright` if `ambientRatio = darkMean / nearMean` is over 0.5.

**Luma sanity check per cycle frame:** with the SYNC references Dn and Ln,
- a lit frame needs `meanLin ≥ Dn + 0.4·(Ln − Dn)`. FAR is allowed 0.4 because it lights the scene less.
- a dark frame needs `meanLin ≤ Dn + 0.25·(Ln − Dn)`.
- Anything else is dropped ("lumaRej").

### Changed: `GlintCamera.kt`
- Add `data class TwoLightOptions(targetCycles=4, maxCycles=6, countdownMs=3000, litMs=300, darkMs=233, evBias=-1.0,
  halfWidthMm=25.0, depthMm=12.0, keepOutMm=4.0, export=false, diagnostic=false)` with `validated()`.
- `fun startTwoLight(o: TwoLightOptions, light: ScreenLight): Boolean` returns false synchronously unless `facing == "front"` and
  the session is open. Modes are `"tl_count" | "tl_meter" | "tl_lock" | "tl_sync" | "tl_run" | "tl_analysing"`.
- `fun cancelTwoLight()`.
- `onImage()` gets a new first branch: `if (mode.startsWith("tl_")) { onTwoLightFrame(img); return }`.
- A new `tlCallback` (CaptureCallback):
  - `onCaptureCompleted` stores `ts → (E, ISO)` in a map of at most 64 entries, and handles metering and lock results.
- Per frame:
  - `YuvUtil.halfLin16(img, work: ShortArray)`: a 2×2 box filter to 640×480 in sensor orientation, then the LUT
    `lin16[v] = round(16·255·(v/255)^2.2)`.
  - The central 50% mean becomes `meanLin`.
  - It records `TlFrame(ts, spanNs, meanLin, motion.speed, motion.angleX, motion.angleY)`.
  - In `tl_run` it drains `light.changes`, labels the frame, and adds `work` to the current cycle's `IntArray` sum for its state.
    The cycle has three sums (N, F, D) and both D steps share one.
- Cycle close: the cycle closes when the first labelled frame of the next cycle arrives, or when the sequence finishes. The sums
  become `ShortArray` means (lin×4, about 1.8 MB per cycle) and the sum arrays are reused. Peak memory is about 13 MB.
- A cycle is valid when all of these hold:
  - at least 2 clean, steady frames each of N, F and D *(per review 6: per-frame gate 0.15 rad/s, above)*
  - the gyro angle between the mean of the N frames and the mean of the F frames is ≤ 0.6°, which is ≈ 5 work px at a 472 px
    focal length. *(per review 6)* `MotionTracker` integrates only x and y, so roll (z) is integrated as well, and a roll of
    more than 0.5° (≈ 3 px at the frame edge) also invalidates the cycle.
  - no expMoved frames
  - *(per review 2)* no touch inside either band (dilated by 5 mm). `LightPanel`'s touch listener records pointer-down
    positions. Such cycles are invalid as `covered`.
- After each cycle close it emits `camProgress(mapOf("twoLight" to mapOf("phase" to "cycles", "cycle", "validCycles",
  "targetCycles", "steady")))`.
- When `validCycles == targetCycles`, it calls `main.post { light.finishSequence(myGen) }`. *(per review 7)* `GlintCamera` gets a
  `main` Handler for this.
- **Finish** *(per review 7)*: after `onFinished`, the camera thread waits until a frame with `ts > lastChange.tNs + L + M`
  arrives (frames are still in flight for ~100 ms), or 500 ms pass. Only then does it close the last cycle and finish:
  - `startPreview()` (AE unlocked) and `main.post { light.hide() }`.
  - `exportExecutor.execute { TwoLightAnalyzer.analyze(...) }`, then `listener.camTwoLight(result)`.
  - Fewer than 3 valid cycles: `ok:false` with the most common invalidity, mapped as *(per review 17)*: `moved` (gyro/shaky),
    `exposure` (expMoved), `covered` (touches), `timing` (too few clean frames or lumaRej).
  - *(per review 2)* If `farLift < 0.35 · sceneLift`, the far band didn't light the scene (palm or thumb over the bottom of the
    screen), so it returns `ok:false, reason:'covered'`. Otherwise g sits at its 0.3 clamp and every glint looks lens-like.
- `MotionTracker` starts with the test and stops at finish, cancel or teardown.
- `teardown()` and `cancelScan()` also abort two-light: `scanGen++`, posting `light.hide()` to main, `camTwoLight(ok=false,
  reason='camera'|'cancelled')`. *(per review 13)* `teardown()`'s `busy` check must include the `tl_*` modes (it currently only
  checks `metering`/`scanning`), and the Dark Trigger `dark` mode too. One agent owns all `GlintCamera.kt` edits for both
  features.
- `Listener` gets the new method `fun camTwoLight(data: Map<String, Any?>)`.

### New: `TwoLight.kt` (pure logic plus the OpenCV analysis; mirrors `tools/twolight.py`)
```kotlin
data class TlStep(val light: TlLight, val holdMs: Int, val cycle: Int /* -1 = sync */, val role: Char /* 'N','F','D' */)
object TwoLightPlan { fun steps(o: GlintCamera.TwoLightOptions): List<TlStep> }      // SYNC + maxCycles cycles, alternating order
data class TlFrame(val ts: Long, val spanNs: Long, val meanLin: Float, val speed: Double, val ax: Double, val ay: Double)
data class LatencyFit(val latencyNs: Long, val contrast: Float, val litMean: Float, val darkMean: Float, val plateauMs: IntArray)
object TwoLightLabel {
  fun label(ts: Long, spanNs: Long, changes: List<TlChange>, steps: List<TlStep>, latencyNs: Long, marginNs: Long): Int // step or -1
  fun fitLatency(frames: List<TlFrame>, changes: List<TlChange>, steps: List<TlStep>, marginNs: Long, fromMs: Int, toMs: Int): LatencyFit
}
class TlCycle(val index: Int, val near: ShortArray, val far: ShortArray, val dark1: ShortArray, val dark2: ShortArray, // (per review 23)
              val nN: Int, val nF: Int, val nD: Int, val gyroDeg: Double, val gyroShiftPx: FloatArray /* (per review 5) */)
object TwoLightAnalyzer {
  data class P(val tophatK: Int = 11, val dilateDark: Int = 3, val minPeak: Double = 6.0, val kSigma: Double = 6.0,
               val nms: Int = 6, val maxCand: Int = 12, val win: Int = 5, val farSearch: Int = 2, val annIn: Int = 6, val annOut: Int = 12,
               val stripLen: Int = 24, val stripHalfWidth: Int = 2,            // (per review 1)
               val gMin: Double = 0.3, val gMax: Double = 1.5, val maxShiftAcross: Double = 12.0,
               val minResp: Double = 0.15, val gyroAgreePx: Double = 1.5,     // (per review 5)
               val glowPeak: Double = 15.0, val glowMaxArea: Int = 60,        // (per review 4)
               val cropHalf: Int = 32)
  fun analyze(cycles: List<TlCycle>, w: Int, h: Int, sensorOrientation: Int, p: P = P()): Map<String, Any?>
}
```
`analyze` is described step by step in section 6, stages A–C.
- Crops and the overview: rotate the work images to upright **without mirroring** (the true view, which matches the un-mirrored aim
  preview). Gamma-encode with **one shared scale per spot**, `s = 1 / max(N crop max, F crop max)`, so the FAR crop is never
  auto-brightened. JPEG via `YuvUtil.jpeg` with neutral chroma. The overview is 480×640, q85, scaled by the p99 of N̄.
- `export=true` (dev, `settings.saveScans`): write each cycle's N, F and D as 8-bit PGM plus `meta.json` (steps, changes, frames,
  L, exposure) to `files/twolight/<id>/`, for `tools/twolight.py --folder`. *(per review 25)* `files/` is
  `getExternalFilesDir(null)`, as for scans (so `tools/pull_scans.sh` works the same way). `deleteAllData` must add
  `"twolight"` to its folder list, because these are pictures of the user's room.
- `YuvUtil.kt` gets `fun halfLin16(image: Image, out: ShortArray)`, with a 256-entry LUT built once.

### Changed: `GlintView.kt`
- Lazy `private var light: ScreenLight? = null`, created from `appContext.currentActivity`.
- `fun startTwoLight(o)` throws `CodedException("E_NOT_READY")`, `("E_NOT_FRONT", "Two-light test needs the front camera")` or
  `("E_NO_ACTIVITY")`.
- `fun cancelTwoLight()`.
- ~~New prop `setMirrorPreview`~~ *(per review 19: cut)*.
- New event `onTwoLightComplete` (`camTwoLight` → `main.post { onTwoLightComplete(clean(data)) }`).
- **Cleanup:** `light?.hide()` is called in `setActive(false)` (screen blur), `onSurfaceTextureDestroyed`, `destroy()`,
  `onDetachedFromWindow()`, `camError`, and after `camTwoLight`.

### Changed: `GlintModule.kt`
- `TwoLightOptionsRecord : Record` with the same fields as `TwoLightOptions`, and `toOptions()`.
- View: `Events(..., "onTwoLightComplete")`, `AsyncFunction("startTwoLight") { view, o: TwoLightOptionsRecord -> view.startTwoLight(o.toOptions()) }.runOnQueue(Queues.MAIN)`,
  `AsyncFunction("cancelTwoLight") { view -> view.cancelTwoLight() }.runOnQueue(Queues.MAIN)`. *(per review 3)* View
  AsyncFunctions run on `appContext.modulesQueue` by default (expo-modules-core 58.2.3, `AsyncFunctionComponent.dispatchOnQueue`).
  Without `.runOnQueue(Queues.MAIN)`, adding the panel to the decor view or calling `window.attributes = …` throws
  `CalledFromWrongThreadException`.
- Module: `Function("twoLightTrace") { data: String -> Log.i("GLINT_2L", data); Unit }`. *(per review 25)* Lines never carry
  data URIs. JSON longer than 3.5 KB is split into numbered `part` lines, because logcat truncates at ~4 KB.
- `OnActivityEntersBackground { cameraActive.keys.toList().forEach { it.cancelTwoLight() } }`. This handles home and the
  app switcher. A camera disconnect or permission loss reaches `teardown` → `camError` → hide.

### Threading summary
- **Main:** `ScreenLight` (Choreographer, window attributes) and the event dispatch.
- **Camera thread `glint-camera`:** requests, results, frames, labelling, accumulation, cycle checks, and draining `changes`.
- **`exportExecutor`:** analysis, JPEG encoding and export.
- **JS:** start, cancel, speech and the result UI.

## 5. TS API (exact additions)

`modules/glint/src/Glint.types.ts`:
```ts
export type TwoLightOptions = {
  targetCycles?: number; maxCycles?: number; countdownMs?: number; litMs?: number; darkMs?: number; evBias?: number;
  halfWidthMm?: number; depthMm?: number; keepOutMm?: number; export?: boolean; diagnostic?: boolean;
};
export type TwoLightPhase = 'countdown' | 'metering' | 'sync' | 'cycles' | 'analysing';
export type TwoLightProgress = { phase: TwoLightPhase; remainingMs?: number; cycle?: number; validCycles?: number; targetCycles?: number; steady?: boolean };
/** Work-image measurements (640x480 half-res, linear luma 0..255). x/y: upright, NOT mirrored, 0..1 of the overview. */
export type TwoLightSpot = {
  id: number; x: number; y: number;
  nearSum: number; nearPeak: number;
  farSum: number;      // max of the local (±2 px) and strip (±24 px along the phone's long axis) searches (per review 1)
  farLocal: number; farStrip: number; stripShiftPx: number; // (per review 1) where in the strip the far max was
  g: number; gRaw: number; // (per review 2) gRaw before the 0.3–1.5 clamp
  q: number; qCycles: number[];
  areaPx: number; crowd: number; darkSum: number; darkPeak: number; clipped: boolean; cv: number;
  cropNear: string; cropFar: string; // data: URIs, same brightness scale
};
/** (per review 4) Emitters found on the dark frame: steady LEDs never survive the dark subtraction as near candidates. */
export type TwoLightGlow = { id: number; x: number; y: number; peak: number; areaPx: number; cropDark: string };
export type TwoLightFailReason = 'cancelled' | 'too_bright' | 'covered' | 'moved' | 'timing' | 'exposure' | 'camera' | 'no_front_camera'; // (per review 2, 11, 17)
export type TwoLightCompleteEvent = {
  testId: string; ok: boolean; reason?: TwoLightFailReason; message?: string;
  cycles: number; validCycles: number; frames: number; latencyMs: number; durationMs: number;
  latencySource: 'sync' | 'default'; refreshHz: number; tonemap: 'linear' | 'lut22'; // (per review 9, 11, 15)
  exposureMode: 'manual' | 'aeLock'; exposureNs: number; iso: number; postRawBoost: number; // (per review 8, 12)
  sceneLift: number; farLift: number; ambientRatio: number;
  overview?: string; overviewW?: number; overviewH?: number;
  spots: TwoLightSpot[];
  glows: TwoLightGlow[]; // (per review 4)
  geometry: { camX: number; camY: number; pxPerMm: number; fromCutout: boolean; nearRect: number[]; farRect: number[]; keepOutPx: number };
};
```
- `ProgressEvent` gets `twoLight?: TwoLightProgress`.
- `GlintCameraViewProps` gets `onTwoLightComplete?: Ev<TwoLightCompleteEvent>`. *(per review 19: no `mirrorPreview`)*
- `GlintCameraViewRef` gets `startTwoLight: (o?: TwoLightOptions) => Promise<void>` (rejects `E_NOT_READY | E_NOT_FRONT |
  E_NO_ACTIVITY`) and `cancelTwoLight: () => Promise<void>`.
- `GlintModule.ts` gets `twoLightTrace(json: string): void;`.
- `src/lib/store.ts` gets `twoLightRef: { crop: string | null; title: string } | null`, `twoLight: (TwoLightCompleteEvent & { at: number }) | null`,
  and `setTwoLightRef()` / `setTwoLight()`. Clear them in `clear()`.

## 6. Decision logic

**Stage A: per cycle, native (`TwoLightAnalyzer`, ported from `tools/twolight.py`):**
1. Scale back to float linear units: `N_c, F_c, D_c = mean/4`.
2. *(per review 5)* Register **same-light images only**: N_c → N_0 and F_c → F_0, with `phaseCorrelate` as in
   `pipeline.py align_pair` (Gaussian σ = 2, z-normalise, Hanning window). Each cycle's D1/D2 take that cycle's N shift. A shift
   over 12 px, or `resp < 0.15`, makes the cycle invalid.
3. *(per review 5)* The N̄ ↔ F̄ offset: the two lights come from opposite ends of the phone, so shadows and shading flip, and
   `phaseCorrelate` between them can lock onto shading. Its shift is accepted only if `resp ≥ 0.15` and it is within 1.5 px of
   the gyro-predicted shift (mean N vs mean F angle × focal). Otherwise the offset is 0 when the gyro angle is ≤ 0.3°, and the
   test fails with `moved` when it's larger. A wrong N↔F shift moves gloss toward "lens", so the rule errs toward rejecting.

**Stage B: candidates on the means over valid cycles:**
0. *(per review 23)* `D̄ = max(D̄1, D̄2)` pixel-wise (the brighter of the two dark steps), so a light that was on in only one dark
   step still counts as lit with the screen dark.
1. Residuals: `Rn = max(0, N̄ − dilate3(D̄))` and `Rf = max(0, F̄ − dilate3(D̄))`. Dilating the dark frame works like the
   pipeline's "dilate unlit 5×5" step: shake can't create edge residue, and the error always goes the safe way.
2. Top-hats: `th_n = tophat(Rn, ellipse 11)`, `th_f = tophat(Rf, 11)`, `th_d = tophat(D̄, 11)`. Glints are ≤ ~6 work px
   including blur. The top-hat also removes the flare's smooth veil.
3. Candidates: local maxima of `th_n ≥ max(6 lin, mean + 6σ of th_n)`, NMS radius 6, at most 12 by peak.
4. *(per review 4)* Glows: local maxima of `th_d ≥ EMISSIVE_PEAK` (15 lin) with area ≤ 60 work px, NMS 6, at most 6, each with a
   64 px dark crop. They become `glows[]` whether or not they are also near candidates.

**Stage C: measures per candidate**, reported raw and decided in TS:
- `nearSum`: the 5×5 sum of `th_n` at the peak. `nearPeak` is the maximum.
- `farLocal`: the **maximum** over shifts of ≤ 2 px of the 5×5 sum of `th_f`. Searching for the maximum is conservative and
  absorbs leftover shake.
- *(per review 1)* `farStrip`: the maximum 5×5 sum of `th_f` over a strip along the image axis that maps to the phone's long
  axis (fixed by `sensorOrientation`, because both bands lie on it), from −24 to +24 work px, ±2 px across. This catches the
  moved highlight of curved gloss up to R ≈ 35 mm at 20 cm. `farSum = max(farLocal, farStrip)`, and `stripShiftPx` is logged.
  A different glint inside the strip can only raise q, which is the safe direction (lens → unclear).
- `g = clamp(gRaw, 0.3, 1.5)` with `gRaw = median_{ring 6–12}(Rf) / median_{ring 6–12}(Rn)`. This is the local matte response,
  because the far band lights the object less. If the ring median of Rn is under 1 lin, use the global median ratio over the
  central 50%.
- **`q = farSum / (g · nearSum)`**, and also `qCycles[c]` from per-cycle top-hats at the same position.
- `areaPx`: connected `th_n ≥ 0.5·nearPeak` pixels inside 15×15 (work px).
- `crowd`: other candidates within 30 px whose peak is ≥ 0.5× this one's.
- `darkSum` / `darkPeak` from `th_d`.
- `clipped`: N̄ gamma-luma ≥ 250 in the window.
- `cv`: std/mean of the per-cycle `nearSum`.

**Stage D: `src/lib/twolight.ts`** (pure, type-only imports, so Node 24 runs it directly like `core.ts`):
```ts
export const TL = {
  MIN_NEAR_SUM: 60,     // 5x5 sum, linear: ~2.4/px over the window; below = noise at ISO 3200 (tune T0/T2)
  Q_LENS: 0.30,         // lens: far ≤ 30% of near after matte normalisation (cat's-eye gone at 19–35° off-axis)
  Q_SHINY: 0.55,        // gloss/matte: ≈1 expected; >0.55 = clearly both lights (half-way, in log terms, between 0.3 and 1)
  Q_CYCLE_AGREE: 0.45,  // a cycle "agrees" with lens if its own q ≤ 0.45 (single cycles are noisier)
  MIN_AGREE: 3, AGREE_FRAC: 0.75, // ≥ 3 cycles and ≥ 75% of valid cycles
  MAX_AREA: 40,         // work px (~160 full-res px): bigger = a surface, not a small lens (stricter than the pipeline's max_area_look 75)
  MAX_CROWD: 2,         // as pipeline max_crowd: many look-alikes nearby = keyboard / fabric / glitter
  MAX_CV: 0.6,          // the near return must repeat; flicker or a moving highlight varies more
  EMISSIVE_FRAC: 0.5, EMISSIVE_PEAK: 15, // bright with the screen dark = its own light
  G_MIN_LENS: 0.3,      // (per review 2) gRaw below this = the far band barely lit this spot: it can't be lens
  MAX_SHOWN: 6,
} as const;
export type TlBand = 'lens' | 'shiny' | 'unclear' | 'glows';
export type TlSpotDecision = { id: number; band: TlBand; label: string; reason: string; evidence: { k: string; v: string }[] };
export type TlVerdict = 'lens' | 'unclear' | 'shiny' | 'glows' | 'not_seen' | 'failed'; // (per review 4)
export type TlDecision = { verdict: TlVerdict; title: string; body: string; speak: string; caveat: string; footer: string; spots: TlSpotDecision[] };
export function decideSpot(s: TwoLightSpot, validCycles: number, p = TL): TlSpotDecision | null; // null = below MIN_NEAR_SUM
export function decideTest(r: TwoLightCompleteEvent, p = TL): TlDecision;
export function traceJson(r: TwoLightCompleteEvent, d: TlDecision): string; // for Glint.twoLightTrace
export const TL_ENABLED = true; // flip to false to hide both entry points if device tests fail
```
**`decideSpot`**, checked in order:
1. `nearSum < MIN_NEAR_SUM` returns null.
2. `darkPeak ≥ 15` or `darkSum ≥ 0.5·nearSum` gives **glows**: "Bright with the screen dark too: its own light (an LED or a screen), or a reflection of another light in the room." *(per review 4)*
3. `agree = count(qCycles ≤ 0.45)`.
4. **lens** if all of these hold: `q ≤ 0.30` (with `farSum = max(farLocal, farStrip)`, per review 1), `gRaw ≥ 0.3` (per review 2),
   `agree ≥ max(3, ceil(0.75·validCycles))`, `areaPx ≤ 40`, `crowd ≤ 2`, `cv ≤ 0.6`.
   Reason: "Far light returned {pct}% of the near light. The test counts under 30% as lens-like and over 55% as shiny."
   - `clipped` doesn't block it: clipping lowers nearSum and raises q, so the error goes the safe way. The evidence shows
     `OVEREXPOSED`.
5. **shiny** if `q ≥ 0.55`: "Far light returned {pct}% of the near light: it reflects both lights, like glass, metal or gloss."
6. Otherwise **unclear**, with the first reason that applies:
   - "Between lens-like and shiny ({pct}%)."
   - "Only {agree} of {valid} cycles agreed."
   - "Too big for a small lens."
   - "Many similar spots nearby, like a keyboard or fabric."
   - "Its brightness kept changing."
   - "The far light barely reached it." (`gRaw < 0.3`, per review 2)
   - When q ≤ 0.30 only because `farLocal` is low and `farStrip` is not: "A matching highlight moved under the far light, like rounded glass or metal." (per review 1)

Evidence keys: `FAR ÷ NEAR` `{round(q·100)}%`, `CYCLES` `{agree} / {valid} AGREE`, `NEAR RETURN` `+{round(nearPeak)}`,
`SIZE` `{areaPx} PX`, and `SCREEN DARK` `{round(darkPeak)}`, plus `OVEREXPOSED` when clipped.

**`decideTest`:**
- `ok:false` gives verdict `failed`, using the copy table in section 3.
- Otherwise sort the spots by band rank (lens, unclear, shiny, glows), then by nearSum, and keep the first 6.
- The verdict is the first band present in the order lens > unclear > shiny > glows. *(per review 4)* `glows` is the verdict when
  there's no other band but either `glows[]` is non-empty or a spot is in band glows. Only an empty result is `not_seen`.
- Copy as in section 3. *(per review 18)* The test asserts that no string except `caveat` matches
  `safe|no (hidden )?camera|definitely|confirm|certain`, and that `caveat` equals the exact constant
  `TL_CAVEAT = "A reflection test can't prove a camera is there, or that a room is safe."`. The caveat itself contains
  "safe", so a blanket check would fail on every case.

## 7. Logging (one tag: `GLINT_2L`; read with `adb logcat -s GLINT_2L`)

Each line is `<event> <json>`.

| Event | Fields |
|---|---|
| `start` | `id, cam:"1", mode:"aeLock\|manual" (per review 12), tsSource, tonemap, refreshHz, postRawBoost (per review 8, 9, 15), geom:{camX,camY,pxPerMm,fromCutout,near:[l,t,r,b],far:[…],keepOut}, opts` |
| `meter` | `ms, aeState, exp, iso, evComp, aeMaxed` |
| `lock` | `exp, iso, held:true/false, fallback` |
| `sync` | `L_ms, plateau:[a,b], contrast, nearMean, darkMean, ambientRatio, nN, nD, verdict:"ok\|low_contrast\|too_bright", L_source:"sync\|default", tail` (per review 9, 11) |
| `cycle` | `c, order:"NDFD\|FDND", clean:{N,F,D}, lumaRej, expMoved, gyroMax, dAngDeg, shift:[dx,dy], resp, across:[dx,dy], valid, why` |
| `spot` | native, per candidate: `i, x, y, nearSum, nearPeak, farSum, g, q, qc:[…], area, crowd, darkSum, darkPeak, clip, cv` |
| `decide` | from TS through `twoLightTrace`: `verdict, spots:[{i, band, reason}]` |
| `done` | `ok, reason, valid, cycles, frames, ms, sceneLift, farLift, ambientRatio` |
| `light` | when diagnostic: `changes:[[step, light, t_ms]…]` |
| `f` | when diagnostic, per frame: `ts_ms, step, clean, meanLin` |

## 8. Tests

### (a) Laptop (no phone)

**Node: `tools/twolight.test.mjs`** for `src/lib/twolight.ts`. Add it to `npm test`:
`node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test tools/explain.test.mjs tools/twolight.test.mjs`.

Named cases:
- `lens_clear`: q 0.12, qc [0.1, 0.15, 0.2, 0.1], area 10, crowd 0 → lens
- `shiny_screw`: q 0.9 → shiny
- `mid_ratio`: q 0.42 → unclear, with the "Between" reason
- `inconsistent_cycles`: q 0.25, qc [0.1, 0.8, 0.2, 0.9] → unclear, with the "cycles agreed" reason
- `big_area`: area 120 → unclear
- `keyboard_crowd`: crowd 5 → unclear
- `remote_led`: darkPeak 40 → glows
- `weak_noise`: nearSum 30 → null, and the test verdict is not_seen
- `clipped_lens`: q 0.2, clipped → lens, with OVEREXPOSED shown
- `flicker`: cv 0.9 → unclear
- verdict priority: lens + shiny → lens; shiny + glows → shiny; glows only → not_seen
- every `ok:false` reason maps to its exact heading and body
- `MAX_SHOWN` is respected
- **honesty:** no output string for any case matches the banned-word regex, and every percentage matches round(q·100)

**Python: `tools/twolight.py`** (numpy + cv2: `plan_steps`, `label`, `fit_latency`, `measure`, `--folder` for exported tests),
tested by `tools/test_twolight.py` (`python3 -I tools/test_twolight.py`) on synthetic 640×480 frames.

Frames: matte texture × light field (N 1.0, F 0.75 with a gradient), Gaussian spots, noise σ 1.5 lin, black level 0.07.

- `label_margins`: L 40 ms, E 33, skew 30, M 12 → no frame within a span plus margin of any change is labelled, interior frames
  are correct, and a +16 ms late vsync gets no wrong label.
- `fit_latency`: L_true ∈ {0, 25, 60, 110} ms plus luma noise → |error| ≤ 12 ms.
- `lens`: N 40, F 4 → q < 0.30 in 4/4 cycles.
- `curved_gloss`: F 0.8× and shifted 1.5 px → q > 0.55.
- `flat_facet`: near only. Documents the **known false positive**: it asserts q < 0.30.
- `led`: equal in D, N and F → no near candidate, or darkPeak ≥ 15. *(per review 4)* It must also appear in `glows[]`.
- *(per review 1)* `convex_R10_20cm`: highlight in N, the same highlight in F shifted 6.4 px along the long axis → q > 0.55, and
  never lens. `convex_R25_30cm`: 7.7 px → not lens. `lens_near_glint`: a lens plus an unrelated gloss glint 10 px away along the
  axis → the lens reads unclear, not lens. This documents the safe-side cost of the strip.
- *(per review 2)* `far_covered`: F lit at 0.1× → test `covered`. `g_clamped`: one spot with gRaw 0.15 → not lens.
- *(per review 5)* `shading_flip`: the same scene with no motion, N lit from the top and F from the bottom (a 3D-shaded
  object) → the accepted N↔F shift is ≤ 1 px, or it is rejected and the gyro is used.
- *(per review 23)* `blink_1hz`: an LED on for 530 ms every 1.07 s, phase-locked to N, without jitter → not lens (glows through
  the max of D1/D2).
- *(per review 4)* `remote_bursts`: a saturated LED in a random 30% of frames (NEC repeat bursts against 33 ms exposures) → glows
  or not shown, never lens, over 50 seeds.
- *(per review 27)* `noise_only`: no spots, σ = 3 lin, 200 seeds → zero lens decisions.
- *(per review 9)* `tnr_residue`: each step's first frame carries 40% of the previous step → with the `tail` rule, mid spots
  (true q 0.45) stay unclear.
- *(per review 15)* `label_60hz`: L jitter ±16.7 ms with M = 20 → no wrong label.
- `shake`: F shifted (3, −2) px plus 1 px per-cycle jitter → registration recovers it, the lens stays < 0.30 and the gloss stays > 0.55.
- `flare`: N gets a +5 lin uniform lift plus a broad gradient → no new candidates, and the gloss q changes by less than 15%.
- `too_far`: lift 0.3 lin → sync verdict low_contrast, the default L is used, and the run continues (per review 11).
- `too_bright`: D = 0.7·N → too_bright.
- `keyboard`: a 4×3 grid of gloss highlights under both lights → crowd ≥ 3 and q > 0.55.

The Kotlin port must give the same `q`, `nearSum` and `area` (±5%) on the `lens`, `curved_gloss` and `shake` cases. To check,
export the synthetic tests with `--export` to `files/twolight/synth_*`, push them, and run a dev `analyzeTwoLightFolder`. **That
parity check is in Later if time is short.** *(per review 12)* The **device-data parity is not optional**, and it costs about
10 minutes. Every T0/T2/T4 run uses `export=true`. Pull the folder, run `tools/twolight.py --folder`, and diff its spots against
the `GLINT_2L spot` lines from the same run (q, nearSum, area within ±5%). This is the only automated check of the Kotlin
analyzer.

**Node additions** *(per review 1, 2, 4, 18)*: `convex_strip` (farLocal 2, farStrip 50 → not lens, with the "moved highlight"
reason), `g_clamped` (gRaw 0.2 → unclear), `glows_only` (no spots, glows 1 → verdict glows, never not_seen), `caveat_exact`, and
the honesty regex applied to every string except `caveat`.

### (b) Device tests

Pavan runs these on the A52s in a dark room, with `adb logcat -c && adb logcat -s GLINT_2L` running throughout.

| # | Setup | Expected screen | Log should show |
|---|---|---|---|
| T0 | Screen aimed at a far dark wall (> 2 m), then at a white sheet at 30 cm | Not seen with the too-far hint (per review 11); then a normal run with no lens | far: `sync contrast < 1.5, verdict low_contrast, L_source default`. Seed `tl_L_<model>_<hz>` from the sheet run. sheet: `L_ms` 20–80 with a plateau ≥ 20 ms, `clean N≥5 F≥5 D≥6`, constant `exp`/`iso`, `mode aeLock`, `held true`. Note `sceneLift` vs `farLift` (expect farLift ≈ 0.6–0.9× sceneLift) |
| T1 | TV remote held on (IR LED) at 30 cm, pointing at the screen | "Glows on its own" or Not seen, never lens | `spot darkPeak ≥ 15` at the remote LED |
| T2 | Another phone's rear camera (camera app closed) at **20, 30 and 40 cm**, facing the screen | "Behaves like a lens" | `q ≤ 0.30` with ≥ 3/4 agreeing. **This sets MIN_NEAR_SUM and Q_LENS.** Record nearPeak per distance |
| T2b | Same phone tilted about 15° | Not seen / unclear | Documents the directionality |
| T3 | Laptop webcam at 30 cm | lens | as T2 |
| T4 | Decoys at 30 cm: screws, keyboard, spectacles, a chrome spoon, a glossy phone screen face-on | Shiny surface (keyboard: Shiny or Unclear "Many similar spots") | `q ≥ 0.55` or `crowd ≥ 3`. A glossy screen face-on: `area > 40`. Note **any** decoy that comes out as lens (expected: small flat facets) |
| T5 | Deliberate shaking | "The phone moved too much" | `cycle valid:false why:moved`, frames `shaky` at speed > 0.15 or dAng > 0.6 (per review 6) |
| T6 | Room lights on | "Too bright for the screen light" | `ambientRatio > 0.5` |
| T7 | Object scan finds a lens → Spot → "Check with two lights" | intro shows the rear crop thumbnail, then a lens result | as T2 |
| T8 | Start a run, then (a) Home, (b) Back, (c) lock the phone, (d) pull the notification shade, (e) a timer alarm or call during the run *(per review 27)* | Brightness back to normal, bars back, refresh mode restored, no white panel left, aim state on return | `done ok:false reason:cancelled\|camera` |
| T0b *(per review 10)* | Screen aimed at open space or a far dark wall (> 2 m), 3 runs | Not seen | **Zero** `spot` lines above MIN_NEAR_SUM. Any spot here is a flare ghost of the near band inside the front optics, and it would read as lens anywhere. If ghosts appear, raise keepOutMm in 1 mm steps until none do, then re-run T2 |
| T9 *(per review 2)* | T2 setup, with the thumb over the bottom band | "The bottom of the screen seemed covered" | `done reason:covered`, `farLift/sceneLift < 0.35` or touches logged |
| T10 *(per review 1)* | Rounded gloss at **20 cm and 30 cm**: back of a spoon, bottle cap, doorknob or chrome tap, pen | Shiny or Unclear, never lens | `farStrip ≥ 0.55·g·nearSum`, `stripShiftPx` 3–16. Any lens result here blocks the demo claim |

Only measured outcomes go into docs/RESULTS.md, as a new section titled "Two-light test, A52s, n = …". Then update the
INNOVATION.md #2 row to the front-camera version.

## 9. Files, order, estimate, risks, Later

*(per review 12)* **Revised order: a go/no-go gate first.** The table below is the original plan. Its 11 h is optimistic. The
Kotlin analyzer port alone is 3 h+, the native pieces depend on each other (ScreenLight ↔ GlintCamera ↔ TwoLight), and Dark
Trigger edits the same files on the same day. The real estimate is **≈ 13–14 h serial, ≈ 7–8 h wall**. To keep the downside
small:
- **Gate A (≈ 3.5 h):** ScreenLight (with WindowLight), the GlintCamera `tl_*` capture path (aeLock only, linear tonemap, NR off,
  reader-only target), plan/label/latency fit, `export=true`, and a dev-only trigger button on `sync.tsx`. Python
  `tools/twolight.py` + `tools/test_twolight.py` run in parallel. Build once, then on the phone run T0, T0b, T2 and T10 with
  export, analysing the pulled frames on the laptop in Python.
- **Go** only if T2 gives q ≤ 0.30 at 30 cm on ≥ 2 of 3 runs, T0b has no ghosts, and T10 has no lens. **No-go:** `TL_ENABLED =
  false`, Gate B is skipped, and docs/RESULTS.md records what was measured.
- **Gate B (≈ 4 h):** the Kotlin analyzer port, `src/lib/twolight.ts` + node tests, `twolight.tsx`, the `spot.tsx` entry, then
  the device parity diff and T1, T4–T9.
- **Cut to Later:** the `mirrorPreview` prop, the `manualUnadvertised` fallback, the `report.tsx` row "moves up with the last
  verdict" (a static row is enough), per-frame `f` logs, a separate UNKNOWN-timestamp path, and the new `twoLight` icon (reuse
  the existing `phone` icon, which is nearly the same path).
- *(per review 13)* One agent owns `GlintCamera.kt`, `GlintView.kt` and `GlintModule.kt` for **both** Dark Trigger and two-light,
  to avoid conflicting edits in `onImage`, `Listener`, `teardown` and `OnActivityEntersBackground`.

**Implementation order (original)** (≈ 11 h serial; ≈ 5–6 h wall with three agents: native / analysis / UI):

| # | Files | Est. |
|---|---|---|
| 1 | `src/lib/twolight.ts` (new), `tools/twolight.test.mjs` (new), `package.json` test script | 1 h |
| 2 | `tools/twolight.py`, `tools/test_twolight.py` (new) | 1.5 h |
| 3 | `modules/glint/.../ScreenLight.kt` (new) | 1 h |
| 4 | `modules/glint/.../TwoLight.kt` (new: plan, label, latency fit, analyzer port), `YuvUtil.kt` (`halfLin16`) | 2 h |
| 5 | `GlintCamera.kt` (two-light modes, metering/lock, frame path, cycles, cleanup) | 1.5 h |
| 6 | `GlintView.kt`, `GlintModule.kt` (record, events, prop, functions, background cancel) | 0.5 h |
| 7 | `Glint.types.ts`, `GlintModule.ts` (GlintView.tsx passes props through unchanged) | 0.25 h |
| 8 | `src/app/twolight.tsx` (new), `_layout.tsx`, `spot.tsx`, `report.tsx`, `store.ts`, `Icon.tsx` | 2 h |
| 9 | Checks: `npx tsc --noEmit`, `npm test`, `python3 -I tools/test_twolight.py`, the existing tests, then `graphify update .` | 0.25 h |
| 10 | Build (background), install **once Pavan says the phone is free**, T0–T8, tune TL and the native thresholds; then docs (RESULTS, INNOVATION #2, HANDOFF, PLAN) | 2 h |

**Risks and mitigations:**
1. **Lens returns may be too weak under a band 4–28 mm off-axis** (the cat's-eye cone could be narrower than assumed).
   - Run T2 straight after step 6, before polishing the UI.
   - Tunables: keepOutMm 4 → 3 and halfWidthMm 25 → 15 (cuts the off-axis light); try 40 cm.
   - If lenses still don't separate, set `TL_ENABLED=false` for Round 2 and say so. **Don't demo a claim we haven't measured.**
2. **The front AE lock may not hold, or the ISP may tone-map dynamically.** Per-frame exposure/ISO checks, a one-time fallback to
   AE OFF (the keys are listed), the cycle-agreement rule, and the 'exposure' failure copy.
3. **Flare from the bright band next to the punch-hole.** The 4 mm keep-out and top-hat. T0 measures it: if `sceneLift` stays
   high when pointing at a far wall, raise keepOutMm.
4. **Display timing or main-thread stalls.** Recorded vsync times, the luma-fitted L, 12 ms margins, the luma check, and the
   dark bracket between every pair of lights.
5. **Hand shake.** Gyro gate, phaseCorrelate, 2 px far search plus dark dilation, "Rest your elbows" copy, and alternating order.
6. **False "lens"** (flat facets, eyes, reflectors). Named in the copy. The test is offered as an extra check after the rear
   scan, never on its own.
7. **The window or brightness isn't restored.** One idempotent `hide()` called from 7 triggers, plus T8.
8. **iQOO 16 differences.** The cutout comes from the API, MANUAL_SENSOR is used when advertised, and everything is logged in
   `start`. No numbers are assumed for that phone.
9. **Time (Round 2 is tomorrow).** `TL_ENABLED` hides both entry points if T2 fails, and nothing else in the app depends on this.

**Cut from Round 2: Later (Final)**
- Split the near band into left and right lobes run in sequence. A lens returns both; a flat facet returns one. This attacks the
  main false positive.
- A linear tone curve (`TONEMAP_MODE_CONTRAST_CURVE`; modes 0–2 are available on the A52s front) instead of the 2.2 LUT.
- Matching the rear-camera spot crop in the front frames (TargetLock/ORB with a mirror flip), so the app can say which result is
  "your spot".
- An ambient light sensor gate (stk_stk31610) shared with Dark Trigger. For now the camera-based too_bright check is enough.
- Colour crops (coating tints), and far-only candidates.
- A rear version with coded torch strength levels (5 levels on the A52s, API 35 `FLASH_STRENGTH_LEVEL`).
- Kotlin↔Python parity on exported tests, and a per-device latency cache.
- Feeding the two-light result into the AI explanation (`spotTemplate`) and the exported report.
- LCD support (dark-frame contamination), and automatic distance guidance.

---

## Review (corrections win)

Adversarial review, 2026-12-19. It was checked against GlintCamera.kt, GlintView.kt, GlintModule.kt, MotionTracker.kt,
Glint.types.ts, GlintView.tsx, spot.tsx, report.tsx, infrared.tsx, store.ts, feedback.ts, controls.tsx, Icon.tsx and DARK_TRIGGER.md;
against expo-modules-core 58.2.3; and against read-only `adb shell dumpsys media.camera | display | SurfaceFlinger` on RZCR905C88K.
Where a correction changes the spec, the section above has been edited and marked "(per review N)". Severity: **blocker** means
the feature would give wrong answers or not run; **major** means a likely failure or unsafe bias that must be fixed for Round 2;
**minor** means a fix that is cheap or only affects robustness or wording.

1. **Blocker: rounded gloss reads as "Behaves like a lens".**
   - **Problem:** §2.3 assumed the highlight moves "≈ 2 px". The highlight moves R·Δα/2, with Δα = 31° / 22.5° / 17° at
     20 / 30 / 40 cm. In work px that's 6.4 px for R = 10 mm at 20 cm and 7.7 px for R = 25 mm at 30 cm (table in §2.3). With a
     ±2 px far search, `farSum ≈ 0` and q ≈ 0. Pens, bottle caps, spoons, taps, doorknobs, glasses and mugs would all pass, and
     because their highlights are small and repeat every cycle, the area, agreement and cv checks don't stop them.
   - **Required change:** add a far search in a strip along the phone's long axis (±24 × ±2 work px). Set `farSum =
     max(farLocal, farStrip)` and add the reason "A matching highlight moved…". Add the Python `convex_*` tests, the node
     `convex_strip` test and device test T10. (§2, §5, §6, §8)
2. **Blocker: a covered far band makes everything look like a lens.**
   - **Problem:** the far band is at the bottom of the screen, where a thumb or palm naturally goes when the screen faces away.
     Then F ≈ D, `gRaw` → 0, `g` is clamped to 0.3, and q = far/(0.3·near) ≈ 0 for every glint.
   - **Required change:** if `farLift < 0.35·sceneLift`, fail with the new reason `covered`. A spot with `gRaw < 0.3` can't be
     lens. Touches inside the bands, which `LightPanel` already receives, invalidate the cycle. The intro copy says "hold by its
     sides". Add tests `far_covered`, `g_clamped` and T9. (§3, §4, §5, §6, §8)
3. **Major: the main-thread work would throw.**
   - **Problem:** view `AsyncFunction`s run on `appContext.modulesQueue` (`AsyncFunctionComponent.dispatchOnQueue`, `Queues.DEFAULT`).
     `startScan` gets away with it only because it posts to the camera handler. `ScreenLight.show()` adds a view to the decor
     view and sets window attributes, so off-main it throws `CalledFromWrongThreadException`.
   - **Required change:** add `.runOnQueue(Queues.MAIN)` on `startTwoLight` and `cancelTwoLight`. (§4 GlintModule)
4. **Major: a steady emitter is silently dropped, and "only glows" says "Nothing lit up".**
   - **Problem:** `Rn = N̄ − dilate(D̄)` removes any steady LED, including a night-vision camera's IR LEDs, which the front camera
     sees (infrared.tsx). So a steady LED never becomes a candidate, and a glows-only test is reported as `not_seen`, which is
     misleading for a hidden-camera app. The glow reason also says "LED or screen" when the light may be a reflection of a room
     lamp.
   - **Required change:** detect `glows[]` separately on th_d. Add the test-level verdict `glows` with copy that points to the
     Infrared screen, and fix the reason copy. (§2, §3, §5, §6, §8)
5. **Major: N↔F registration across different lighting is unreliable, and it errs toward "lens".**
   - **Problem:** the near and far lights come from opposite ends of the phone, so shading and shadows flip. `phaseCorrelate`
     with `resp ≥ 0.05` can lock onto shading. A wrong shift above 2 px misaligns gloss highlights, which pushes q toward lens.
   - **Required change:** register same-light images only (N_c→N_0, F_c→F_0). Accept the N̄↔F̄ shift only if it agrees with the
     gyro within 1.5 px and `resp ≥ 0.15`. Otherwise use 0 when the gyro angle is ≤ 0.3°, else fail with `moved`. Add the
     `shading_flip` test. (§6 Stage A)
6. **Major: the gyro gate is too loose.**
   - **Problem:** 0.35 rad/s means 0.35 × 33 ms × 472 ≈ 5.5 work px of smear in a single frame. The existing scan uses 0.15 rad/s
     on this same phone. `MotionTracker` integrates only x and y, so roll is unmeasured, and 0.5° of roll is ≈ 3 px at the
     frame edge.
   - **Required change:** gate each frame at ≤ 0.15 rad/s (frames that fail are dropped, not the whole cycle), integrate z, and
     add a roll limit of 0.5°. (§4)
7. **Major: the sequence lifecycle has gaps.**
   - **Problem:** metering and lock take a variable time (≤ 1.5 s + 0.5 s), but `run(steps)` is a fixed Choreographer plan.
     `finishSequence` → finish would drop frames still in flight (~100 ms after `ts`). `ScreenLight` has no generation token,
     so `onFinished` can fire after a cancel. `GlintCamera` has no `main` Handler.
   - **Required change:** use the `hold()` → `run()` handshake. Every callback carries `myGen`. Finish waits for a frame past
     `lastChange + L + M`, or 500 ms. Add a main Handler. (§4)
8. **Major: post-RAW digital gain is unchecked.**
   - **Problem:** the A52s front lists `postRawSensitivityBoostRange [100, 3199]` and has `postRawSensitivityBoost` in its
     request and result keys. The ISP can change up to 32× of gain while exposure and ISO look locked. The manual path must also
     set the boost, or it runs darker than metered. The same gap exists in `lockAndPulse()` for the rear scan (pre-existing, not
     fixed here).
   - **Required change:** check the boost per frame (2%) and set it in `manual`. Log it. (§4, §5)
9. **Major: ISP processing between frames biases the ratio.**
   - **Problem:** `NOISE_REDUCTION_MODE_FAST` may blend frames over time. Residue from one step into the next makes Rf → 0
     faster than Rn, which moves in-between spots toward lens. The 2.2 LUT is only a guess at Samsung's curve (and the vendor
     `liveHdr` tags exist). Yet `TONEMAP_MODE_CONTRAST_CURVE` (mode 0, 64 points) is listed, so a linear curve costs one request
     key.
   - **Required change:** use NR OFF, a linear tonemap curve with an echo check (falling back to the LUT), video stabilization OFF,
     and the SYNC step-response `tail` check. Add the `tnr_residue` test. The tonemap curve moves out of Later. (§4)
10. **Major: flare ghosts are untested.**
    - **Problem:** a bright band 4 mm from the punch-hole can form compact ghost spots inside the front optics. Ghosts appear
      under NEAR only, so q ≈ 0 and the result reads "lens" wherever the phone points. T0 only checked `sceneLift`, which
      catches the veil but not ghosts.
    - **Required change:** add T0b, aimed at open space (zero candidates required, otherwise raise keepOutMm). Run it in Gate A,
      before any UI work. (§8)
11. **Major: `too_far` blocks the main target, and the L fit depends on it.**
    - **Problem:** a small black camera on a shelf with the wall 2 m behind gives low scene-mean contrast. Under the spec it
      stops with "didn't reach anything" even though the lens return doesn't depend on the scene mean.
    - **Required change:** `too_far` is no longer a failure. Use a stored device default L (seeded in T0) with M = 20 ms and no
      luma check. The not_seen result gets a too-far hint. Fail with `timing` only when no default exists. (§3, §4, §5)
12. **Major: the scope doesn't fit the time, and the Kotlin analyzer has no test.**
    - **Problem:** 11 h serial is optimistic: the Kotlin analyzer port alone is 3 h+, the native pieces depend on each other, and
      Dark Trigger is built the same day. "Run T2 after step 6" comes after the analyzer port, which is too late for a go/no-go.
      Parity is deferred, so nothing checks the Kotlin analyzer.
    - **Required change:** Gate A first (capture plus export, analysed in Python on the laptop), go/no-go on T0, T0b, T2 and T10,
      then Gate B. Cut `mirrorPreview`, `manualUnadvertised`, the moving report row, `f` logs and the new icon (reuse `phone`).
      Device-data parity (export, then a Python diff) is required. Revised estimate ≈ 13–14 h serial, ≈ 7–8 h wall. (§4, §8, §9)
13. **Major: it collides with Dark Trigger.**
    - **Problem:** DARK_TRIGGER.md also adds a first branch to `onImage`, a new `Listener` method, new modes, a background
      reset, and its own window-brightness owner (`darkWindow`). Two save/restore paths for the same window attributes can
      restore each other's values. `teardown()`'s `busy` set only knows `metering`/`scanning`.
    - **Required change:** one shared `WindowLight` owner with acquire/release, disjoint mode names, `busy` covering `tl_*` and
      `dark`, and one agent owning the three Kotlin files. (§4, §9)
14. **Minor: the hidden preview keeps redrawing.**
    - **Problem:** the TextureView under the opaque panel still redraws at 30 Hz, which adds main and RenderThread work during
      the timed sequence.
    - **Required change:** two-light requests target only the ImageReader. (§4)
15. **Minor: refresh rate and timestamp range.**
    - **Problem:** the A52s supports 120 and 60 Hz, and `refresh_rate_mode` is 2 (adaptive). At 60 Hz the vsync jitter is
      16.7 ms, which exceeds M = 12 ms, and the bottom band lands up to ~15 ms after the top. Some HALs also stamp the start of
      readout, which makes L negative, while the fit started at 0.
    - **Required change:** pin `preferredDisplayModeId` to the highest-refresh mode during the test. Use M = 12 ms only at
      ≥ 110 Hz, otherwise 20 ms. L range −60…200 ms. Add the `label_60hz` test. (§4)
16. **Minor: L comes from a single NEAR pulse.**
    - **Problem:** a 2% plateau on one 300 ms pulse is close to the noise.
    - **Required change:** refit L on the cycle frames after the run (`L_cycles`). If the two disagree by more than M, fail with
      `timing`. (§4)
17. **Minor: failure reasons are mapped wrongly.**
    - **Problem:** too few clean frames or lumaRej fell back to "The phone moved too much". `no_front_camera` showed "Camera
      stopped".
    - **Required change:** add `timing` with its own copy, and give `no_front_camera` its own copy. (§3, §4, §5)
18. **Minor: the honesty test fails on its own caveat.**
    - **Problem:** the mandatory caveat "…or that a room is safe" matches `safe` in the banned regex.
    - **Required change:** exempt only the exact `TL_CAVEAT` constant and test it for equality. (§6, §8)
19. **Minor: the aim preview doesn't fit how the phone is held.**
    - **Problem:** the front camera faces the same way as the screen, so the user sees the preview only while it shows them.
      Un-mirroring it makes the selfie view confusing, and it costs a native prop.
    - **Required change:** cut `mirrorPreview`. The aim copy becomes "Press start, then turn the screen to face the object". The
      result images stay un-mirrored, which is the correct view from behind the phone. (§3, §4, §5)
20. **Minor: the cue and duration copy is wrong.**
    - **Problem:** `feedback.say` is silent when the voice setting is off, but the intro promised speech. The duration is
      6.6–9.5 s after the countdown, not "about 7".
    - **Required change:** pick the cue line from the settings, say "about 10 seconds", and add "keep fingers off the screen". (§3)
21. **Minor: the lens copy is incomplete.**
    - **Problem:** it leaves out the main known false positive, small flat shiny facets.
    - **Required change:** name them in the lens body. (§3)
22. **Minor: the physics text in §2.1 is wrong.**
    - **Problem:** an ideal cat's-eye return lands within about one pupil diameter (≤ 1–2 mm) of the source, which is inside the
      4 mm keep-out. The test relies on the wider halo, as the torch scan does, not on a "few-degree cone".
    - **Required change:** correct §2.1. This keeps the docs supportable and explains why keepOutMm is the first tuning knob for
      T2. (§2)
23. **Minor: a blinking light can phase-lock with the cycle.**
    - **Problem:** a ~1 Hz blinking LED with the 1.07 s cycle can stay lit in N and off in F every cycle, and averaging the two
      dark steps halves it in D.
    - **Required change:** add a random 0–60 ms per dark step, sum D1 and D2 separately, and use `D̄ = max(D̄1, D̄2)`. Add the
      `blink_1hz` test. (§4, §6, §8)
24. **Minor: an autofocus front camera can hunt (iQOO 16).**
    - **Problem:** an autofocus front camera may refocus between steps.
    - **Required change:** trigger AF once while metering, then use AUTO (locked). (§4)
25. **Minor: privacy and log hygiene.**
    - **Problem:** `files/twolight/` isn't in `deleteAllData` (which covers scans, evidence and synth). Logcat truncates lines
      at ~4 KB.
    - **Required change:** add `twolight` to `deleteAllData`, never put data URIs in logs, and split long lines. (§4)
26. **Minor: "no re-renders" isn't true.**
    - **Problem:** hiding the bars changes the insets, so `useSafeAreaInsets` users re-render once at show and once at hide.
    - **Required change:** none in native code. State it in the spec, and don't call `setState` while running. (§4)
27. **Minor: tests are missing.**
    - **Problem:** there's no `noise_only` false-lens rate, no intermittent-remote (NEC bursts) case, and T8 lacks the
      notification shade and an alarm or call.
    - **Required change:** add these cases. (§8)

**Still true after review:** the front-camera-plus-screen geometry is sound. The band math checks out: 16 px/mm, lens at
(540, 60), 0.29 cd, 3.3 lux at 30 cm. The A52s front capabilities in §4 match the dumpsys: LIMITED, PER_FRAME_CONTROL,
AE/AWB lock, AE modes [0, 1], (30,30) fps, REALTIME timestamps, fixed focus with hyperfocal 0.477 D, a 1280×960 YUV stream,
NR 0–3 and tonemap 0–2. No new permission and no prebuild are needed. Whether a lens returns enough light under the near band
(risk 1) is still unknown until T2 runs, and Gate A exists to answer that before the UI work.
