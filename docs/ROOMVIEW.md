# The room view: one plan to build from

28 December 2026, branch `room-view`, from bce55b7. Four builders (A, B, C, D) work from this page at the same time in one copy.
Background, not needed to build: `UX.md`, `TECH.md`, `PERF.md`, `lab/pano_lab.py` in `/home/pavan/Desktop/IQUU/work/roomview/`.
**Where they say something else, this page wins.** Sizes are dp on a 411 x 914 window unless marked px. Nothing here has run on a phone yet:
[E] = estimate, [?] = not verified. K = `modules/glint/android/src/main/java/expo/modules/glint/`.

## 1. Rules for every builder

- Touch only your files (section 4). Need something in another file? It is in section 5; if it isn't, do without and say so in your report.
- No Gradle, prebuild, adb, phone, commit or push. No new library. Kotlin can't be compiled here: read your file again as the compiler would.
- `npx tsc --noEmit` and `npm test`: one at a time, only C runs the whole set. Others run their own test file.
- New controls are made of the parts we have (`Glass`, `Press`, `Icon`, `Txt`, springs from `tokens.ts`). No gloss, glow or new colours.
- Never write: safe, clear, 4K, VR, 360, a distance, "nothing here". Pictures of a home live only in the vault entry and in memory: no cache file, no log.
- Not changed by anyone: burst pattern, exposure and focus lock, 30 fps range, frame size, WINDOW, STRIDE, MAX_PENDING, `Params`, scores, bands,
  merging, sensor rates of the scan, and the order "analyse first, picture afterwards" in `finishScan`.

## 2. Decisions

| # | Decision | Reason |
|---|---|---|
| 1 | Keep the frames the scan already takes and join about 30 of them into one band, up to 8192 px round | They hold about 17 px a degree; today's picture keeps about 1 |
| 2 | Camera, torch and detector stay as they are. No second stream now | A second large YUV beside ours is not guaranteed ([CameraDevice](https://developer.android.com/reference/android/hardware/camera2/CameraDevice)) and could move the torch timing |
| 3 | Model the arm: the phone turns about 0.4 m from the body | In the lab, seams went from 43 px to 1.3 px (hard case 3.6). The lab is synthetic |
| 4 | Main view = standing **inside**, filling the screen. "From above" stays as overview | From above the room covers 20% of the screen with the panel in the middle, 13% in Result, 8% in Find (computed from `roomPose`). That is the "30 percent" complaint |
| 5 | Panels open **low**: room 88, result and find 188 | 79% of the screen is above the low room panel |
| 6 | One textured box, coloured by direction from the eye, for both views | From the eye it looks right on any walls; 12 triangles instead of up to 130,000 discs |
| 7 | 1x is clamped to 38 to 60 degrees across | The band is about 56 degrees high seen from the axis (not 67). Filling the height would give 33 degrees across: too soft |
| 8 | Zoom limit: 1 picture px = 1.2 dp, at least 2x, at most 4x | In dp the A52s and the 1440 px iQOO behave the same: about 2.4x |
| 9 | **One** vault entry `roompic.<id>`, new binary content | `db.ts` deletes every `roompic.*` that no room uses, and `restore.ts` skips it. Extra entries would vanish |
| 10 | The picture is stored before the result event, as today; the viewer opens from memory | JS links the id; Keystore speed on our phones is unknown ([KeyDroid](https://arxiv.org/html/2507.07927v1): 2.56 s for 4 MiB on a Pixel 8, about 0.1 s for 1 MiB on others) |
| 11 | Marks on a sharp picture are placed from view and pixel, not from the old bearing | The bearing is seen from the phone, the picture from the axis: up to about 5 degrees apart [E] |
| 12 | On a sharp picture the marks are drawn in GL; JS keeps the touch and TalkBack areas | JS marks lag behind a fling |
| 13 | "Look around" by moving the phone: yes. **Headset: no**, not for this final | See below |
| 14 | The discs stay in the entry and in the code | They are the fallback, unchanged |
| 15 | Switch `room.sharp`: "off" gives exactly today's app | One tap before the demo if anything is unsteady |

**Headset, honestly.** The kit is alive ([Cardboard v1.36.0, October 2026](https://github.com/googlevr/cardboard/releases)), but Matterport stopped recommending
Cardboard for comfort and speed ([Matterport](https://matterport.com/blog/introducing-new-vr-mode)). We have no depth: both eyes would get the same flat picture. It
needs a viewer, lens correction, landscape and a new native library, and the classic viewers are made for phones smaller than the iQOO 16.
Standing in the scan and looking round by moving the phone gives the feeling to everyone, with nothing to buy.

**"4K", honestly.** 8192 px round is wider than 4K, but the detail is that of the camera frames: about 21 real px a degree from the axis against
27 on the A52s screen at 1x (stretched about 1.3 times), softer on the iQOO's finer screen. Sharp compared with today, not a 4K photo.

## 3. What the user sees

### 3.1 The room page
```
 0    status bar, picture behind it, fade 0 to 120, black 55% to 0
 44   top bar, 48, as today; LayerSwitch right, 10 below it, as today
      the picture, edge to edge, under everything
 700  [Inside | From above] 96 x 48, left 16   [ZoomSteps] 40 high, centre   [Look around] 48 round, right 16
 756  room strip: Glass pill, 48 high, 16 from the sides
 818  panel, 88 high (Room) or 188 (Result, Find)
```
Gaps: strip to panel 10, controls to strip 8. They ride on the panel's spring `pnH`. Fade behind them: 80, black 45% to 0.

| Free height (panel top minus top bar) | Then |
|---|---|
| under 300 | strip and lower controls fade out |
| under 170 | the note goes (today's rule) |
| under 40 | the picture stops drawing (today's rule) |

**Panel heights** (all times the text scale). If the low height leaves nothing out, there is only one.

| Panel | Low | Middle | Tall | Opens |
|---|---|---|---|---|
| Room | 88: name, status, Scan | 306 | as now, up to 660 | **low**, then keeps its height while the page is open |
| Result | 188: title, one line, the tiles | 408: facts, room, saved in | all | low |
| Find | 188: name, verdict, the tiles | 408: photos | all | low |
| Others | as today | | | as today |

In Result the tiles move directly under the title. A tap on the grabber goes to the next height, from tall to low. Result and Find close with their
back or cross as today, or with a flick down from low. A tap on the picture while the panel is tall lowers the panel and does nothing else.

### 3.2 Inside, gesture by gesture
| Gesture | Result |
|---|---|
| Opens | After a scan: 1x, facing where the scan started, then one turn to the first find (`az`). Later: the worst find in the middle. No finds: the start, level |
| One finger | The picture sticks to the finger. Fling spring `34, 11.5`, at most 360 degrees a second. Round without end |
| Up, down | To the edge of the seen band plus 10 degrees, never past 80; soft end, spring back |
| Pinch | Round the point between the fingers. 0.8x to the limit, soft past both, back with `ds` |
| Double tap | At 1x: 2x at that point. Else: back to 1x, same direction |
| Tap on the picture | Hides controls, strip, bar and panel (`fade 200`); a tap brings them back. Never with TalkBack |
| Tap on a mark | Selects it, turns to it at 2x, opens Find low |
| Tap on the chosen half of the switch | Home: first look, 1x |
| Zoom steps | 1x, 2x, and the limit if it is 3x or more. Between them the true value: "1.4x" |

When the panel moves, 1x follows the free height, unless the person has turned or zoomed.
**From above:** drag, pinch, two fingers and double tap as today. Note "Shape is approximate". The camera flies between both with spring `lv`,
keeps the direction, sound `fly`; a new tap turns it round at once.
**What was checked** works in both; inside it is a 35% tint, green where turned past, amber where not.

### 3.3 The strip
48 x 48 arrows at both ends: the mark before, the mark after (likely, then not sure, then not seen; left to right within each). Between them a
line 6 high for all directions: green = turned past, white 16% = not. Dots: 10 orange likely, 9 amber not sure, 6 green fine, dashed ring not seen.
The window: white frame 20 high, corner 6, as wide as the view. Drag it or tap the line to turn; `tick` when a find passes the middle. The middle of
the line is where the scan started; the window leaves on one side and comes in on the other. No finds: no arrows. Shown from above as well.

### 3.4 Look around
1. Press the round button (sound `on`). Bars, strip and panel leave. **No jump:** the phone's movement is added to what is on the screen.
2. The first three times, for 3 s: "Move the phone to look around."
3. Close, 48, top left. "Centre", pill 48 high, bottom middle. Both go to 40% after 3 s, back to full with a tap.
4. Drag, pinch and double tap still work. Movement is divided by the zoom, so a trembling hand doesn't shake the picture at 2x.
5. The horizon stays level when the phone tilts, held sideways too. Then only the two buttons turn their icons.
6. "Centre": level, facing the selected find or the first look, as a cut under a 90 ms fade.
7. A selected find out of view: one `EdgeArrow`, no number.
8. More than 65 degrees up or down: "Hold the phone up." After 60 s without movement the sensor stops: "Paused. Tap to go on."
9. Close, back or leaving the app ends it; the direction stays. It is never on by itself. No sensor or "Remove animations": no button.
   (Movement as the only way in would break [WCAG motion actuation](https://www.w3.org/WAI/WCAG22/Understanding/motion-actuation); every direction can also be reached by finger.)

### 3.5 Marks
| State | Below 1.5x and from above | Inside from 1.5x |
|---|---|---|
| Likely, confirmed | disc 32 | ring 56, 3 wide, orange, sign 22 at its upper right |
| Not sure | disc 27 | the same in amber |
| Fine | dot 13 | dot 13 |
| Not seen | dashed disc 27 | the same |

Selected: 1.3 times larger. Touch areas 53 / 48 as today. The ring shows a direction, not a size: it doesn't grow with the zoom.

### 3.6 States and words (C puts them in `copy.ts`; reuse a text that exists)
| State | On the screen | Words |
|---|---|---|
| Opening | Soft preview first, the sharp picture fades over it (200 ms). Spinner after 350 ms, only without a preview | "Opening the room" |
| Sharp part failed | The preview stays and works | "This is the small picture. The sharp one didn't open." + "Try again" |
| All failed, or no picture | Flat map, as today | today's words |
| Old room, or a scan that fell back | From above; no view switch, zoom steps or look around | "This picture is from before sharp pictures, or the sharp one didn't work. Scan again for a sharper one." once per room |
| Facing a part nobody saw | Plain dark plate, 3 degree soft edge | "I didn't look here." when over half of the free area is dark |
| First time inside, once | | "Swipe to look, pinch to come closer." |
| At the zoom limit with a find chosen | | "This is as close as the picture goes." + "See the photo" if it has one |

Switch: "Inside", "From above"; spoken "See the room from inside", "See the room from above". Button, spoken: "Look around by moving the phone"; its
cross: "Stop looking around". Strip, spoken: "Direction", "Next mark", "Mark before".
**TalkBack:** the picture is one adjustable element: "Picture of the room, from where you stood. Facing Glint 1, not sure. 3 marks." Up/down = next
or previous mark. Actions: Zoom in, Zoom out, Turn left, Turn right (45 degrees), Look from above / inside, Start view. Nothing hides by itself.
**"Remove animations":** every flight and turn is a cut with a fade under 100 ms.

## 4. Who owns which file

No file is in two hands. A file not listed is not touched.

| | Changes | New |
|---|---|---|
| **A** capture and picture | K: `RoomPicture.kt`, `OrientationHub.kt`, `Vault.kt`, `GlintCamera.kt` | K: `RoomPano.kt`; `tools/test_roompano.py` |
| **B** viewer | K: `RoomGlView.kt`, `GlTextureView.kt`, `GlintModule.kt`; `modules/glint/src/`: `Glint.types.ts`, `GlintModule.ts`, `RoomView.tsx`; `tools/r3-native.test.mjs` | K: `PanoBox.kt`, `RoomMotion.kt`, `RoomMarks.kt`; `tools/test_roomview.py` |
| **C** screens | `src/r3/shell/*`, `src/r3/parts/*` except `CameraPill.tsx`, `src/r3/screens/`: `RoomScreen`, `RoomPanels`, `Replay`, `HandScreen`; `src/r3/panels/find/*`; `src/r3/data/*`; `src/r3/tokens.ts`; `src/app/settings.tsx`; `package.json`; the other `tools/r3-*.test.mjs` | `src/r3/shell/`: `RoomStrip.tsx`, `ViewSwitch.tsx`, `LookAround.tsx`, `roomLook.ts`; `tools/r3-room.test.mjs` |
| **D** speed | K: `RoomProcessor.kt`, `GlintPipeline.kt`, `YuvUtil.kt`, `LiquidView.kt`, `DeviceState.kt`; `src/r3/springs.ts`, `src/r3/parts/CameraPill.tsx`, `src/r3/screens/CameraScreen.tsx`, `src/app/_layout.tsx`, `src/app/parity.tsx` | `tools/r3-speed.test.mjs`, `tools/test_rotate.py` |

`package.json`: C adds `tools/r3-room.test.mjs` **and** `tools/r3-speed.test.mjs` to the test line. `docs/*`: the coordinator.

## 5. The contracts

### 5.1 Directions, used by all
`rel` = degrees from the start of the scan, positive to the right, -180 to 180. `elevation` = degrees above the horizon. The box (HALF, HEIGHT, EYE in
`RoomPicture.kt`): x right, y ahead (= start), z up, the eye at (0, 0, EYE). `RoomPicture.place(rel, elevation)` stays. The test `r3-shell` reads these
constants from the Kotlin text: **keep those lines.** The old thumbnail camera lives on only in `src/r3/report/mark.ts`, for pictures made with it.

### 5.2 D to A: the spot knows its pixel
`RoomProcessor.Spot` gets `var view: Int, var px: Double, var py: Double`: absolute view index and the glint's place in the upright lit frame, px. Set in
`merge` where a spot is made and where a higher score replaces it. `buildResult()` adds the keys `"view"`, `"px"`, `"py"`. Nothing else in the result changes.

### 5.3 A: capture
```kotlin
// OrientationHub: the last 4 s of (sensor time, matrix); nothing existing changes
fun matrixAt(tNs: Long): FloatArray?          // slerp; null = outside the buffer

class RoomPano(private val lowMemory: Boolean) {
  class Shot(val view: Int, val nv21: ByteArray, val w: Int, val h: Int, val focalPx: Double, val midNs: Long?, val exposureNs: Long,
             val gyroSpeed: Double, val sharpness: Double, val late: FloatArray)      // late = the matrix the detector used
  class Result(val source: PanoSource, val views: Int, val rhoMedian: Double, val log: JSONObject)
  fun offer(s: Shot, startBearing: Double)                                            // camera thread; returns at once; never writes to nv21
  fun finish(deadlineMs: Long, onStep: (Int) -> Unit): Result?                        // null = discs only
  fun direction(view: Int, px: Double, py: Double): DoubleArray?                      // rel, elevation from the axis
  fun cancel()
}
// Vault
fun writeBytes(ctx: Context, name: String, plain: ByteArray)     // same sealing and file format as write()
```

### 5.4 A to B: the picture
```kotlin
class PanoSource(
  val width: Int, val height: Int,             // px of the whole band; width = 360 degrees, height a multiple of 16
  val topDeg: Float, val heightDeg: Float,     // elevation of the first row; rows are even steps of elevation
  val ppd: Float,                              // real picture px a degree, for the zoom limit
  val preview: ByteArray,                      // JPEG, the whole band, 2048 wide
  val seen: ByteArray,                         // PNG, 8 bit grey, 512 x 96, 0 = no view saw it
  val tiles: List<ByteArray>,                  // JPEG, left to right, each 1024 wide (4096 wide band = 4 tiles)
)
class RoomModel(/* as today */) { val pano: PanoSource? }        // null = old room or fallback
RoomFiles.stored(ctx, id): RoomModel           // reads both formats; the picture just built comes from memory
```
Column `u = fract(rel / 360)`: the left edge is the start of the scan. Row `v = (topDeg - elevation) / heightDeg`. Plain sRGB, `lift` as in v1.

**The entry `roompic.<id>`:** `"GRM2"`, header length (4 bytes, big endian), header (JSON, UTF-8), the parts one after the other.
```
{v:2, n, lo, hi, eye, lift,  pano:{width,height,topDeg,heightDeg,ppd,views,rhoMedian},  patches:[],
 parts:[{k:"discs",len},{k:"preview",len},{k:"seen",len},{k:"tile",len}, ...]}
```
First byte `{` = version 1, read as today. `discs` = the v1 PNG, not base64. Readers skip unknown `k` and fields. Goal 3 MB, over 8 MB encode again at q80,
still over: discs only. The backup's `dataVersion` stays: an older app shows its flat map for such a room and reads all the rest. `patches` stays empty; it is the place for a later zoom picture `{rel, elevation, width, height, ppd, part}`.

### 5.5 A to JS, through the scan result
**Since 29 December `place(mark)` instead of `direction()`:** the band shows each place from one view, often not the one that saw the find best. In
between the hand has moved, so a near thing lies some degrees beside (the real webcam: 3.7). `RoomPano.settle` goes to the view the band shows there:
what the detector saw in it (`sights`), else a small piece is matched (`RoomPlace.kt`), else the old direction stays.

A spot of the result gets `picRel` and `picElevation` if `direction()` knows them, and x, y, z from them; else x, y, z as today. `RoomResult` gets
`pictureSharp: boolean`. `bearing`, `relBearing` and `elevation` keep their values: Find it needs them.
C stores `onPicture?: { rel: number; elevation: number }` on the observation; `stageOf` uses it for marks **on the picture only**, else `direction`.

### 5.6 B to C: the view (types in `Glint.types.ts`; all new props optional, without them the view is as today)
```ts
mode?: 'above' | 'inside';                 // flies with spring lv; without a sharp picture it stays above. Absent: `outside` and `look` rule (intro)
insets?: { top: number; bottom: number };  // dp covered by bar and panel; the middle and 1x follow it when inside
motion?: boolean;                          // look around by moving the phone
selected?: string | null;                  // marker id
// RoomMarker gets  look?: 'likely' | 'unsure' | 'fine' | 'unseen'   -> drawn in GL when sharp !== 'none'; absent = JS draws it
onRoomState: { state, message?, sharp: 'none' | 'preview' | 'full' | 'failed' }     // again at every change
onLook:  { rel, elevation, across, zoom, maxZoom, dark, moving, motion: 'off'|'on'|'flat'|'paused', roll, byHand }   // at most 30/s, the last one always
onTap:   { x: number; y: number }          // one tap that no mark took; with a double tap it doesn't come
export type GlintRoomViewRef = {
  lookAt: (rel: number, elevation: number, zoom: number | null, how: 'spring' | 'cut') => Promise<void>;  // null = keep the zoom
  zoomTo: (zoom: number) => Promise<void>;
  centre: () => Promise<void>;             // level and restart the phone's zero
  reload: () => Promise<void>;             // "Try again"
};
```
- `across` = degrees over the view's width; `dark` = share 0..1 of the free area nobody saw; `roll` = degrees the phone is tilted; `byHand` = the person turned or
  zoomed since the last `lookAt`. JS does no camera maths: strip width, steps and texts come from `onLook`.
- `lookAt` and `zoomTo` before the picture is there: the last call is kept and done then. `mode="above"`: `lookAt` turns the room (`rel` to the back).
- View functions run on the main thread by default ([Expo modules](https://docs.expo.dev/modules/module-api/)): post to the GL thread, never wait for it.
- `onProject` keeps its shape and rate; with GL marks JS uses it for the invisible touch areas only.
- Must keep working unchanged: `intro/RoomScene.tsx` (asset rooms, `yaw pitch distance centreY reveal markers still`), Replay, HandScreen.

### 5.7 B for D, and D for the coordinator
`GlTextureView` (B): `fun setQuality(pxPerDp: Float)` and `fun setMinFrame(ns: Long)`, from any thread, up and down. D uses them in `LiquidView`.
`RoomProcessor.parity(ctx: Context): String` (D) returns JSON `[{id, windows, equal, firstDiff}]`; B exposes it as `AsyncFunction("roomParity")`, typed
`roomParity(): Promise<string>`; D shows it on the parity page.

### 5.9 Added while building (28 December; this wins over the lines above)
- Camera view: `skipPicture(all: boolean)`, so that Skip and Discard really end the work on the picture.
- `lookAt` has a third way, `'drag'` (at once, no fade). It resolves when the view was told, not when it is there.
- `onLook.elevation` from above is that of the view inside.
- Storing has its own 7 s (`STORE_MS`), so the total can pass 12 s. Tiles are packed again at q80 from 4 MB if time is short, always over 7.5 MB.
- `RoomPano.freeBytes` is set just before `finish`.
- Fonts come only from the native folder now: run `expo prebuild` before a build, or the text falls back to the phone's font.

### 5.10 The small room picture (29 December)
- `RoomSmall.kt`: the opened room from above (pitch 54, yaw -34 unless a find needs another), 384 px WebP, transparent round the room. With a map of distances it is one frame of `PanoBox` in an
  offscreen EGL surface, so the same `RoomShape` and shaders as the opened room, and no copy of them to keep in step. No map, no time or any error: the assumed box,
  worked out in software, with one plain tone for the walls and one for the floor where nobody saw anything.
- **Time after a sweep:** 5 s at most, and never of the 2.5 s that are kept for storing the room (`SMALL_MS`, `KEEP_MS`). The box has 1.5 s of that, the shape what is
  left. Each runs on a thread of its own that is left alone when it is late, so a graphics driver that hangs costs the small picture its shape and nothing else.
- Where no picture looked nothing stands: `RoomShape` fills the map from the sides there, for the walls, but makes no thing of it. That holds for the opened room too.
- `SmallCamera` moves back until the whole room is in the picture with 3% to spare. As that differs for each room, the picture comes with `look`: where each find is on it
  (`Room.thumbLook`). `report/mark.ts` uses that; a picture without it is an old one, and its fixed camera still holds.
- **Which side it is taken from (version 3, `SmallCamera.choose`).** Always from -34, the wall towards us is cut away, and a camera that hangs there had no dot. Now
  72 yaws are tried. Each find that counts (confirmed, likely, not sure, strongest first; never "not a camera" or one where no lens was seen) takes away those that
  don't show it, unless none would be left. Of the rest the one nearest to -34 is taken. "Shows" = not cut, not on a wall that is left out, not behind something
  (`hides`, and `covered` for the blocks as they are drawn), 6% from the edge, and still so 25 degrees to either side: a wall seen edge-on is a line with a dot on it. The
  opened room turns right up to the find; the card only as far as it has to. No side shows it: no dot. In 12 rooms on the laptop, 72 directions each as
  the only find: 531 of 864 had a dot from -34, 862 have one now.
- **On the ceiling, or high on a wall** (a smoke detector): nothing is drawn above the cut, so the dot is at that height straight below the find (`RoomShape.underCut`,
  `BOX_CUT` for the box). Nothing is drawn round it there, so what is behind it says where it is: the picture is taken from the side where that is the nearest wall
  (`cutAway`, `inTheAir`). From over the wall it would be the floor, as if the find lay there. The opened room still puts such a mark at its real height.
- **When it is turned again:** when another find has become the first and is not on the picture (`smallDone`), once; `look.open` says how many finds decided, so the same is
  never asked twice. A picture that shows the first find stays, whatever else changed.
- **A report about any other find** (`report/roomPicture.ts`): when the stored picture doesn't show it, the page has one made for itself as it opens, turned to that find.
  Page and PDF use the same picture and dot (`withOwn`). It is held while the page is open and never stored: one for each find would grow with every scan and have to be
  deleted with every room, and turning the stored one would change the lists behind the report, and again for the next. Until it is there the frame shows that it is
  loading; after 8 s it is the stored one without a dot. If the background turns the stored one to another find while the page is
  open, the page asks for its own then (`stillOwn`). Sending waits for it. It and the background take turns (`inTurn`).
- The list of places remembers the version a small picture is done for (`smallDone: 3`), not only that it is done: that list outlives an update of the app.
- **The floor nobody saw (`RoomShape.floorTone`, also in the opened room).** Its tone went out from all that was seen at the height of the floor. Where hardly any floor was in
  the pictures, the front of a bed that the map puts at that height made all of it wine red. Now: cells two away from any thing; the colour that most places of the
  plan agree on, a calm one before a loud one; what differs is left out. A map can also put the real floor a little too high. So with under 0.4 m2 at the height of the
  floor, flat places up to 0.45 m above it count too; that can be the top of a bed, so there a red, violet or blue that wins is not believed (`FLOOR_CLOTH`). Still
  under 0.4 m2, or less than 65% agree: it goes over to the middle tone of the picture, darker and with a third of its colour. Mean distance to the floor that was really
  seen (CIE Lab): 19 full turns 8.4 before, 5.6 now, none more than 1 worse; 226 parts of them (120, 200, 280 degrees) 10.3 before, 7.1 now, 24 more than 1 worse. The worst
  is a third of a turn in tumroom (18.9 to 25.9), where something white and low is taken for the floor. Three of the recordings use a borrowed map of distances.
  The assumed box keeps its own tone: this rule was better there in most rooms, but far worse in three.
- `shell/smallPictures.ts` makes a picture again, one at a time, from 4 s after a start: an older kind, after `onRoomShape`, a box that stands for a measured room
  (`look.again`), and one that doesn't know a find that was added since. Not while a camera is open: that is asked before reading, before the shape, before the frame and
  before the box, but a part that has begun goes on. The old picture is deleted only after the place is saved with the new one. Three failures or boxes (one for
  each start of the app counts), or a room picture that can't be read, and what is there stays for good.
- The large card and the room tiles show it without a ground. The small pictures in lists keep their dark rounded tile, and the report its dark box, as for photos.
- Raise `RoomSmall.VERSION` and `SMALL_PICTURE` (`records.ts`) together to have all made again. Look at it with `tools/room_bench.py --small`. Not yet tried on a phone.

### 5.11 The floor lap: how it is recorded (29 December). What becomes of it: 5.12
- The switch is `room.floor`, "Floor lap" in Settings, Developer. Only "on" switches it on. Off: JS sends no `floor`, and `finishScan` takes the lines it had.
- After a whole first turn one more, with the phone tilted 54 to 67 degrees down (A52s; `FloorTrack.steep` works it out from the lens, and the hint stays until 56: with less the floor under the feet is on no photo). The screen shows it: `parts/TiltGuide.tsx`, the phone from the side with the zone to reach, from `news().aim`; angles in `scan/tilt.ts`.
  In the place of the big button is a ring with the share of the circle that is photographed. It is no button: a press only says "No need to press. Just keep turning." Skip is a small button beside it and needs two taps, the back gesture too
  (31 December: with "Perfect angle" on the screen the big button was pressed like a shutter, and that was Skip). A call or another app in between ends the lap, and the screen says so. It is for the picture only: its frames are never searched for lenses,
  and no word of it says so. The finds are on the phone before it begins (`askFloor` in `roomScan.ts`).
- Order: analysing, roomFinds with `floor: true`, `startFloor(whole)` within 20 s (all photos of the finds are stored first), `floorLap` news, `floorLap` with `end`, onScanComplete.
- Nothing is made of the turn while they turn for the floor (since 30 December, 15:00). The export thread waits in `FloorLap.await`, which has a time limit, then asks again whether the
  depth model can run, and goes on exactly as without a lap: distances, `roomPlan`, band, picture, result. Before, the model ran beside the lap. It works on the chip that also draws the
  screen: in the log of the first real lap (01:17) it ran from 4 s before the lap's start until 5 s before its end, one frame took 985 ms, 31 frames were skipped, and 23 photos were refused for want of a
  sensor reading. The price: the wait that was hidden behind the lap comes after it now, about 25 s on the A52s, as after any turn without one (measured at 00:51 with heat 3: 25.4 s; the model is 19 s of it, the band 4 s). Matching the photos during the lap would not
  shorten it: that takes 2.4 s and has always run beside the model. The number under "Building your room" begins at 25% after a lap (`Work.lap`), so that it keeps moving.
- `endFloorNow` in `GlintCamera` is the only way out: the preview first, then the result may go. Teardown, a new scan, cancel, skip and drop take it before
  anything else. `finishNow` before the lap was begun is a late word about the turn and changes nothing.
- It ends by itself: all 18 parts, or 16 without two missing side by side after 350 degrees (`done`), 20 s without the tilt, 25 s without a new part, 130 s in
  all from the end of the turn, heat status 4 (offered up to 3: on 30 December a turn alone brought the A52s to 3, and the first limit of 2 refused the lap), short of memory, the camera gone. `FloorTrack` decides that and has no Android in it.
- No lap although the switch is on: `roomFinds.floorWhy` says why (`FloorWhy`: turn, picture, camera, heat, memory, depth, other), and it stands under
  "Building your room", also after a lap that ended by itself. Nothing is spoken about a lap that was never offered.
- After a lap "Skip the picture" and "Another place" are away for as long as the last line runs (2.5 s, `floorEnds`): they come up where "Skip the floor"
  was. The last line is also shown there, for a phone whose voice is off. Too warm for a lap: the preview torch rests until the result is here.
- After a lap the band gets 16 s instead of 8: the phone is warmer.
- Kept only with "Save scans on this phone", in the folder of the sweep: `f<part>.nv21`, upright like `v<k>.nv21`, and `floor.json`, written last. Its fields are
  those of `work/floorlap/join2/FORMAT.md`; `ms`, `answerMs`, `tiltMs`, `lost` and `heat.most` are extra. No `floor.json` = the lap is not complete.
  `complete` also needs every chosen part on the disk. The 5 newest sweeps with a whole lap (16 parts or more) stay, later places of a scan don't push them
  out any more (`RoomRecorder.makeRoom`); without laps the old rule holds. About 1.8 GB at most.
  The parts stay in memory for the join (5.12), also when nothing is kept: as the camera gave them, 33 MB in all, or as JPEG when the app has less than 96 MB of Java memory left.
- Log tag `GlintFloor`: `turn` (why there is none), `open`, `offered` or `not offered`, `start`, `part`, `end`, `result` (how long the work waited; the second time `afterMs` = what the person waited after the lap), `model` (`afterMs`: how long after the end of the lap the
  depth model began; `screen`: frames of the window from `start` to `end`, how many took over 33 ms, how many of those in the first 10 s, and the longest), `sums` (speed and tilt as
  least, middle, most; heat, free memory, bytes).

### 5.12 The real floor in the 3D room (30 December). Built, not yet tried on a phone
- **What it is.** `FloorPano.kt` joins the 18 views of the lap to one picture of the floor from above, 5.6 x 5.6 m, 1024 px, and a mask that says how much of it to
  show. It is a copy of `tools/floorpano.py`, function by function. Where no view saw floor there is a plain tone that fits beside it, never a made-up pattern.
- **The switch is the same**, "Floor lap" (`room.floor`). Off: no lap, and `RoomFiles.stored` leaves the floor of a stored room out, so every room has its plain one.
- **Only when 5.14 gives up** (since midday of 30 December): the photos from inside and the room from above come first, and with the latter nobody would see this floor.
- **When.** `RoomFloor.kt` holds the lap in memory after the result is out. It begins once the room is stored and has its distances (also if they come later, `RoomLater`),
  no camera is in use, the app is in front, 500 MB are free (a first guess), the AI isn't answering and heat is below 4, all for 4 s. Low priority, two threads, one from heat 3 on. A new sweep,
  a deleted picture or the end of the app drops it. A camera or short memory stops it: 3 tries in 20 minutes. Out of sight, too hot or beside the AI it waits where it is, 2 minutes at most, and
  that costs no try. Any failure = the plain floor.
- **What is said.** `depthStatus().floor` = `{id, state}` of the last room with a whole lap: `coming`, `ready`, `unfit` (the check refused it) or `failed`. The result panel has one line for each
  (`RESULT.floor`), after the one about the distances. Every change comes as `onRoomShape` with `floor`. While it is `coming` no new version of the app is installed.
- **What is said in the room.** `inside` beside `state` is about the photos for the look from inside, and `depthStatus().pending` names the rooms whose photos are kept and wait. `floorLine` in
  `roomLook.ts` makes one line of it (`INSIDE.floorComing`, `floorWaits`, `floorUnfit`, `floorFailed`), under the picture and also when the picture has the whole screen (`FloorWords.tsx`; there
  the two about a failure go after 12 s). It goes away when the photos are there. While the result is open only the result says it. A room that has no floor and no news says nothing: JS is not told
  whether a stored room has these photos. The small picture is made again once, when `inside` is no longer `coming`.
- **It may refuse.** `FloorPano.whyNot`: little, cut, step, broken, apart, band, place, walls. Then nothing is stored.
- **Kept** in the entry of the room: parts `floor` (JPEG 88) and `floorOn` (8 bit PNG, 512 px), header `floor: {side, ground, px, apart}` (`RoomFiles.addFloor`). Only an entry with distances
  (`GRM3`) can have it. Older versions of the app skip parts they don't know. About 30 to 80 kB.
- **Drawn** by a second program, made from the text of `MESH_FRAG` by `floorFrag()` and only for a room with a floor: the picture lies where the plain tone was, so what the turn saw stays as it is.
  A room without a floor is drawn by the old program with the old text. If the second one can't be made, the room has its plain floor.
- An open room is not loaded again: `RoomFloor.watchers` tells the view, which reads the floor and lays it into the picture (`PanoBox.lay`). It fades in; angle, zoom and place stay.
- **Looking down.** Inside a room with a real floor one may look down to 72 degrees (`PanoView.tilts`), else the floor could hardly be seen: the pictures of the turn end at about 40. Looking up and
  the first view are as before. At the feet, where no view of the lap saw floor, there is the plain tone. "I didn't look here." still shows there: the lap is never searched for lenses.
- The small pictures of rooms keep the plain floor: they are kept by JS, and switching off would
  need all of them made again.
- **"Build again"** of a kept sweep with `floor.json` also joins its floor, with the distances just made. With debug on it writes `out/floor.jpg`, `out/floor_on.png`, `out/floor.json` and `floor` in
  `rebuild.json`, also when the check refuses it. If a room of the app is clearly from the same turn, the lap is joined to that room too, against its own picture and distances. "The same turn"
  (`RoomFloor.twin`): the detail of the two pictures agrees by 0.75 without moving one against the other. Measured on pictures the app made again: the same sweep 0.83 and more, others 0.11 at
  most, turned by 0.7 degrees 0.66. Not measured: the picture of a scan against its own rebuild.
- **The weak place.** On the only real lap so far the answer hangs on small things. The laptop shows it with the kept files, but with noise of one grey level added, 6 of 12 tries were refused
  ("step" 5 times, "band" once), and with JPEGs instead of the raw views it was refused too. So the app keeps the raw views in memory, and a scan and "Build again" get the same pictures.
  A plain floor gives little to hold on to. Trying again with more corners passed
  the check in 2 of 4 such cases, but nobody can say yet whether those floors are better, so the app doesn't do it.
- **Tests.** `tools/test_floor.py`: constants against the Kotlin text, a made-up lap against its true floor, mixed-up views refused, storage and shader text, and the lines from the lap to the screen. Log tag `GlintFloor`, lines `floor` and `no floor`.

### 5.13 The same floor from above as from inside (30 December)

A room with the inside view (`Sphere*.kt`) has a round picture of everything below the turn. Until midday only the view from inside used it; from above
the floor was the plain tone, dark, because that tone was not lifted like the new pictures. Pavan: "it's just blur grey floor".

- `ROUND_TEXT` in `RoomMesh.kt` changes the shader of the shape: floor, walls and things below the band look up the round picture by direction, with the
  same formula and the same laying over the band as `SPHERE_FRAG`. No new texture is loaded.
- Behind a thing the plain tone stays (now lifted): no photo saw that floor.
- What lies flat on or stands low on the floor and has no shape of its own is drawn flat on it, as the camera saw it from the standing point.
- It has priority over the floor of 5.12. Rooms without a round picture, and phones that refuse the shader, are drawn as before.
- The furniture is still the old, coarse shape. The new one is 5.14.

### 5.14 The room from above, made of the same photos (30 December). Built, not yet tried on a phone

- **What it is.** Four straight walls, the floor and the things as smooth surfaces, all coloured by direction from the pictures of the inside view (`RoomSphere`). What a thing hid is
  a plain soft tone, the back of a thing a dark one: nothing is made up. Method and numbers: `work/sphere/model/ALGORITHM.md` (not in the repo).
- **Made** by `SpaceRun.kt`: `SpaceRoom` (walls, what is bare), `SpaceFar` (distances), `SpaceThings`, `SpaceMesh`. No Android in them. It reads the inside view as it is stored,
  JPEG and all, so what is measured is what will be shown, and it can begin again after a stop without the sphere's large pictures.
- **Order after a scan** (`RoomFloor.work`), each with 3 tries of its own: "disc" (inside view, stored and shown at once), "space" (this), and only without an inside view "floor" (5.12).
  A failure or a stop of one never costs what is stored already. When "space" gives up, the room is what it was before: 5.13 on the old shape.
- **It gives up** (`SpaceNo`, first word in the log) at: no lap, solve, skirting, wall, open, corner, points, size, photos (they and the room do not belong together), things (over 254).
  All limits come from ONE real room, spoiled copies of it and made-up rooms.
- **Kept** as part `space` of the entry (about 350 kB), tied by a check sum to the pictures it was made of (`RoomFiles.addSpace`). Other pictures, damage, or too big = the old view.
- **Drawn** by `SpaceDraw.kt`. It turns all the way round (`SpaceRoom3.turn` can limit it to the sides that were photographed best, `ENOUGH` = 0 switches that off: a wall that can never be seen would be missed); pitch 35 to 70.
  It opens on the side, among the equally good ones, where no large dark back (a screen) is in the way.
- **Rims.** Nothing tells how far a plain wall is close to a thing, so a strip of wall or floor used to stand up with the thing like torn paper. `SpaceMesh.peeled` gives it back: where
  the picture goes on from bare wall into the thing without an edge and in the wall's colour, up to 4.7 degrees wide. Wider is a thing (a white cloth before a white wall).
- **Seams.** One thing can fall into two: the patches end on a 5 degree grid, and two halves of a bed measured 5 cm apart in height count as two level tops, which are never joined. From above
  one saw the floor through the gap. `SpaceThings.seams` closes it where the picture goes on without an edge (three cells to both sides alike): with a long border of that kind the two are one thing,
  and both sides are bent until they meet, up to a gap of 0.3 (ln of the distances). A short border is bent only up to 0.15, and not at all where the photos measured the step too: a black lid before a
  black suitcase shows no edge either, and without that rule the lid was pulled back onto the suitcase. In all 24 laptop solves that were looked at the bed is whole. Where the surface moved by
  more than 4 %, it came nearer to 68 % of the solved points (median error 0.112 -> 0.078; without the rule 50 %, 0.075 -> 0.087). Gaps in dark or small things near the walls stay as they were.
- **A second choice.** When the four walls found first are refused, the others that were tried are judged too. One of them counts only if above the eye over 95 % of the points that way lie on the wall, on
  each of the four, at least 5 points on each. 25 of 27 laptop solves get a room now, 23 before. In 1072 spoiled copies 54 more get the right room and 2 a wrong one (the floor's height 30 % off, one
  wall's points moved by a fifth: there the points themselves say so).
- **The small picture** (`RoomSmall.above`) shows it too, from the side from which it opens, turned only as far as it turns there. If it can't be drawn: the shape, then the box. JS has it
  made again when the room is "ready" (`smallPictures.ts`).
- **"Build again"** does the same and writes `out/space.bin`, `out/solved.bin` (cameras and points, to run it again on a laptop) and `space` in `out/sphere.json` and `rebuild.json`.
- **Laptop**, 3 threads: 8 s and 600 MB for the whole program; the inside view before it 41 s and 880 MB. That one took 63 s on the A52s. This part has not been measured on a phone.

- **Walls whose foot is hidden** (`SpaceRoom.kt`, build 12, device test pending): a line counts as a skirting only where the floor's colour lies in front of it (before, the upper edge of a bed did). Each wall is
  checked against its own solved points; a hidden wall is placed by points and corner edges and refused if they don't tell, or if no solved point comes near it. `SpaceMesh.kt` lays no wall-coloured patch on the
  floor, `SpaceThings.kt` keeps thin legs and the top they carry together. A refused room keeps the older view from above.

### 5.15 The photos of a lap wait on the phone until both views are made (30 December). Built, not yet tried on a phone
A scan of that day had its floor from above, but nobody made the photos for the look from inside: the app was closed 80 s after the scan, and they were only in memory.
- **Order** (`RoomFloor.work`): the inside view first ("disc"). The floor of 5.12 only when that can't be made, for the view from above shows the same photos now. The quiet time before it is 2 s, was 4.
  A phone too hot for the distances holds it up for 5 minutes at most, no longer for 20. Made without them, the floor is the same, but the picture of the turn stays the phone's own.
- **Kept** (`LapKeep.kt`) as soon as the result is out, before anything is made: the 18 photos of the lap (JPEG 95), those of the turn as they are, their poses, the finds. One vault entry a photo and the
  head last, `local.lap.<ms>.<room picture>`: encrypted, in no backup, not touched by a restore, whole or not at all. Measured on a recorded sweep: 21 MB (lap 8, turn 13). With less than 200 MB free nothing is kept, and it is made from memory as before.
- **Deleted** when the room from above (5.14) is made or refused, with the room's picture (`Vault.delete`), with everything, after 3 failed tries, after 7 days, and when it is damaged or its room is gone.
- **Goes on** (`RoomFloor.wake`) when the app starts or comes to the front: one room at a time, the newest first, under the same conditions, after 6 quiet seconds and 30 s after the last camera. A new sweep stops it and costs nothing.
- **Tries** are written down before they begin, so a crash of the native part ends after 3. Taken back: a camera, a new sweep, too hot, out of sight. Not taken back: an error, or short memory (2 in a row, the third another time).
- **A stop costs only the step it was in** (`SphereRest.kt`, `RoomFloor.Begun`; built 30 December, device test pending). Finished steps of the inside view stay in memory: the turn's picture (PNG), the solved cameras, the distances
  photo by photo, the alignment round by round, the cuts. Measured on a recorded sweep: 13 to 26 MB; 40 MB at most for all rooms together. They go when memory is short, after 10 minutes, with the room and with the app, never to the disk.
  Used again only for the same photos, places and distances (check sum); if what was kept fails, it is made again from nothing. On the laptop the result after 12 to 42 stops was the same bit for bit, on two recorded sweeps. A stop in the last second, while the result is packed, costs the turn's picture and the painting (about 16 s). The room from above
  begins anew after a stop, but after a new sweep it no longer needs the inside view made again.
- **How far it is.** `depthStatus().floorShare`, 0 to 1: the finished steps, weighted by what they took on the A52s (`SphereRun.TAKES`). Only `ComingWords` asks for it, once a second. No number during the first step (9 s).
- **What is said.** `onRoomShape` and `depthStatus().floor` have `inside`: `coming`, `ready`, `failed`; `depthStatus().pending` = the rooms that wait. A room that is put off leaves `floor` and is only in `pending`.
  An event for a room of an earlier day has no `floor` until something is stored.
- **One big thing at a time** (`RoomFloor.others`): it waits for a sweep whose picture is still joined (`GlintCamera.finishing`), for distances that come later and for "Build again", of which only one runs. Free memory has to be above Android's own low mark as well, so that a short phone waits instead of using up its tries.
- With "Floor lap" or `room.sphere` off nothing is kept, and what is there is not made. With only `room.sphere` off a new scan still gets its floor of 5.12. Photos older than 7 days go then too.
- **Tests.** `tools/lap_format_test.kt` (for the JVM: packed, unpacked, damaged, cut off) and the quoted lines in `tools/test_floor.py`.

### 5.16 Whole floor, no smears, the find in the picture (31 December, build 16). Built, not yet tried on a phone

Found in one new bedroom scan: the floor under the feet was a blurred disc although photos showed it, a dark red cloud lay on the white wall, and the webcam that the sweep had found was not in the picture.
- **Floor (`SpherePaint.feet`).** Before: the outermost ring that was under 98.5 % seen decided, and all inside it was blurred, plus 7 degrees. Now only what no photo shows is filled, in its real shape, with the colour and the light of
  the bare floor round it (a bed, a mat or a table leg gives no colour) and grain as strong as the floor's. No lines or things are drawn. Where the chosen photo ends, another one that sees the place is painted.
  Real photo within 35 degrees of straight down, five recordings: 34, 59, 62, 59, 78 % before, 79, 91, 86, 92, 94 % now. `plainBelowFeet` is now the radius of a round patch as large as the filled part, `plainMost` its furthest corner.
- **Light (`SphereLevel`).** A photo learns its light from the phone's panorama only where both show the same thing. The cloud came from the red curtain, which the panorama had where the photo had the wall.
- **Finds.** `SphereMark.sights` says where the photos of the turn show a find (kept with the lap, "sights" in its head; older laps have none and are read as before). The first six finds each keep a photo that shows them whole, cuts near them
  are dear, and their place is computed from that photo, not searched for. Largest error where it could be measured: 0.14 degrees, 0.89 before.
- **From above (`SpaceThings`, `SpaceMesh`, `SpaceRun`).** Pieces of one thing are joined, upright things of unknown depth stand as one cut-out, what hangs on a wall stays in the wall's picture. Loose things in the five rooms: 172 before, 93 now.
- **Known:** a cut can still go through a near thing that is not a find (in the new scan the left side of the sofa ends in a straight edge). From the side and behind, things are a skin seen from one place, with ragged edges.
  A room whose walls are hidden all round, like the kitchen, still gets no view from above. All limits were set on five recordings of one home.

### 5.8 Switches, read natively from the prefs `glintguard` with `getPref` / `setPref`
`room.sharp`: "off" = no `RoomPano`, viewer treats every room as `sharp: 'none'`. `room.cache`: "on" = decision D4 below. Missing = sharp on, cache off.
C adds both to the Developer part of `settings.tsx`.
- **Both views.** From the moment the inside view is stored the head says `shown`: the photos then wait only for the room from above, nobody is told, and `pending` leaves the room out. If the app ends right then,
  both are made again the next time (a minute of quiet work), because the solved camera places are not kept.

## 6. Part A: capture and picture

1. `closeCycle` offers the same `litUp` array to `RoomPano` (no copy on the camera thread). Pose at the exposure: time stamp + (exposure + rolling shutter skew) / 2
   through `matrixAt`; if the time source is not REALTIME or it returns null, use `late`. The detector keeps its own matrix.
2. Own thread, background priority, queue of 2 (a full queue drops the shot). Bins of 12 degrees; keep the least `gyroSpeed x exposure x focalPx`, within 0.5 px the
   sharper one. Kept as JPEG q95 in memory. Matrices of all views are kept for `direction()`.
3. `finish`, after `rp.finish()`: neighbours at half size with CLAHE: corners (220, 0.01, 12 px), LK (21 x 21, 3 levels) there and back, keep under 0.7 px.
   Arm ratio `k = extra shift / turn`, `rho = k / (1 + k)`; median of the room; not within 0.05 to 0.45: 0.2 and plain seams.
4. Refine yaw and pitch over the ring, sensor as anchor (0.15, 0.02), limit 1.5 degrees, else the sensor's pose. Never solve for the focal length.
5. Warp: for direction d, sample view i along `d - rho * h_i`. Strip borders from **one** shared list of whole columns (the lab rounds twice and leaves a black
   column). Cross-fade over the middle 12%. One gain for the picture, as `build()` does. No inpainting, no sharpening, no invented pixels.
6. Width 8192; 6144 under 1.5 GB `availMem`; 4096 if `lowMemory`; never more than 1.2 x 360 x ppd. Preview q80, tiles q90. Release every `Mat`; warp and encode one tile at a time.
7. The small picture is made by `RoomSmall.kt` (5.10); discs built as today and put into the same entry.
8. **Time, from the end of the analysis:** band until 8 s, then it is dropped; discs about 1 s; storing up to 2 s; 12 s in all, as today. Skip works as today.
9. Log one line, tag `GlintPano`, numbers only: ms per step, views, corners per pair, seam step median and 90%, rhoMedian, bytes, W x H. In `Vault`: bytes and ms of seal
   and open, no names.

**Fallbacks:** anything throws or runs out of memory (catch `OutOfMemoryError` too): discs. Under 8 views or 90 degrees: discs. Under 6 corners in a pair: sensor pose and the
room's median. Seam step 90% over 8 px: plain seam; over 20 px: discs. Storing fails: today's rule.
**Second, only when 1 to 9 are steady on the phone:** local arm grid 9 x 72, DIS flow at the seams.
**Test `tools/test_roompano.py`** (numpy, cv2, under 60 s, no private pictures): a synthetic room with a known arm. Checks: strips cover every column once; `rho` within 0.05;
seam step 90% under 8 px; `direction()` maths within 0.5 degrees; the row and column formulas of 5.4; and it reads the constants from `RoomPano.kt`, so both can't drift apart.

## 7. Part B: viewer

1. `PanoBox`: the box with a real perspective `w` (today's shader divides by hand with w = 1, which can't clip from inside). From outside walls towards us are culled; from
   inside all faces are drawn. Shader: section 9 of TECH.md, with `textureGrad` so that no line shows where the turn closes.
2. Preview texture first, sharp one beside it, cross-fade 200 ms. Decode on the worker, one tile at a time, recycle at once. Upload in slices of 1024 x 256, one a frame;
   mipmaps last; anisotropy 4 if there. Ask `GL_MAX_TEXTURE_SIZE`; too small: decode at half size.
3. Zoom: `focal1x = (width / 2) / tan(across / 2)`, where across fits the band into the free height, clamped to 38..60. With the phone tilted over 45 degrees sideways the
   sides swap. `maxZoom = clamp(1.2 * ppd / (focal1x * pi / 180), 2, 4)`, focal in dp.
4. Frame rate: full density for the band, 8 ms minimum while something moves, nothing drawn at rest. Over 12 ms on average for 30 frames: one step lower. Discs as today.
5. `RoomMotion`: own `TYPE_GAME_ROTATION_VECTOR` listener at 5000 us on its own thread (200 Hz is the limit without a permission,
   [Android](https://developer.android.com/develop/sensors-and-location/sensors/sensors_overview)); not `OrientationHub`, which belongs to the scan. Split into bearing, elevation, roll; add the
   turn since the start to yaw and pitch, divided by the zoom; undo the roll. Low-pass 40 ms under 1 degree/s, none above 10. Past 65 degrees keep the bearing and
   report `flat`. No prediction now. Unregister on hide, detach, `motion=false` and after 60 s of rest.
6. `RoomMarks`: signs drawn once with Canvas into one small texture (shapes and colours from `parts/Marker.tsx`), sprites on top of the picture, in the same frame.
7. The unseen look: `K.night` one step lighter, 3 degrees soft edge from `seen`. Floor and ceiling are mostly unseen: a plain plate, never invented.
8. Never crash on low memory: catch it, stay on the preview, report `failed`.

**Fallbacks:** tile error: preview + `failed`; preview error: discs (`sharp: 'none'`); shader or context error: discs, then `state: 'error'` and the flat map, as today.
**Test `tools/test_roomview.py`:** the same maths in numpy with constants read from the Kotlin text: direction to u, v and back; no seam at rel 0; zoom limits for 411, 360 and
480 dp and ppd 17, 21, 40; the pinch point stays under the fingers; look-around has no jump at the start and a level horizon at 0, 90 and -90 degrees.

## 8. Part C: screens

1. `Panel.tsx`: heights `'tiles'` (188 / 408 / full), grabber tap, flick down from low. Room opens low. Result: tiles under the title.
2. `PanelScreen`: `bare` (everything but the picture hidden), used by the tap and by Look around.
3. `RoomStage`: `mode`, `insets`, `selected`, ref; view switch, zoom steps, strip, look around only when `sharp` is `preview` or `full`. Until the first `onRoomState`: no controls, no jump.
   Marks: with `sharp !== 'none'` give `look` and make the JS `Marker` invisible (it keeps touch and label); else as today.
4. `roomLook.ts`, pure: order of marks for the arrows, first look, window and dots on the line (with wrap-round), steps from `zoom` and `maxZoom`, spoken directions
   ("ahead", "to the left", "to the right", "behind you"), when each hint shows.
5. Data: `onPicture` through `glintsOfSweep` and `observationOf`; missing in old records is normal. No schema step.
6. Replay and HandScreen stay from above, without the new controls. The flat map stays.
7. Hints seen (first time, three times, once per room): small prefs, not in the place record.

**Test `tools/r3-room.test.mjs`:** everything in `roomLook.ts`; a mark uses `onPicture` on the picture and `direction` on the flat map; old records and backups without the field;
one id per picture still survives stray clean-up and restore; heights at text scale 1, 1.3 and 2; none of the forbidden words in the new texts.
C runs `npx tsc --noEmit` and `npm test` at the end, when A, B and D have finished.

## 9. Part D: speed

Heat is the first problem: status 3 after about 7 minutes of scanning (noted on the A52s). In this order:

| # | What | Proof |
|---|---|---|
| D1 | `view, px, py` in `Spot`; one log line `window <n> <ms>` | same result map apart from the new keys |
| D2 | `useFrames` under 30 fps with `setTimeout`; coverage strip at 10 fps | `r3-speed.test.mjs` |
| D3 | Heat ladder for the liquid only: status 2 = 0.8 px/dp and 15 fps; 3 = still, colours only; back up when cool | coordinator, forced status |
| D4 | One analysis per view: cache of blobs, ORB and pair homographies, **as a second path behind `room.cache`** | `roomParity`: every double equal over all saved scans and sliding windows. Not proven by the evening of 29 December: stays off |
| D5 | `homographyToRef`: release on every return; baseline skipped for rooms by a flag, default as now | same outputs |
| D6 | `rotateNv21Cw` in blocks, 270 in one pass | `test_rotate.py` has old and new as the same index maps for 0, 90, 180, 270 |
| D7 | Remove `useFonts` and the empty first view: `app.json` embeds the same ten files ([Expo font](https://docs.expo.dev/versions/v58.0.0/sdk/font/)) | coordinator compares three screens |

`GlintPipeline.analyze` itself stays as it is for close-ups and imported scans. NPU: no; Google's list of supported Qualcomm chips doesn't have the iQOO 16's
([LiteRT](https://developers.google.com/edge/litert/next/qualcomm)). The AI text on screen at once stays as it is.

## 10. Coordinator: order, measuring, good numbers

**Before the first new install**, on v7: 5 room scans of one scene and M1 to M5 (PERF.md, section 6). Without them "the same as before" can't be shown.
Then: build once all four are done; `adb shell cmd package compile -m speed -f com.redstring.glintguard.r3` after every install (no code, the first scan is no longer the
slowest [E]); test. Never uninstall, never push into the app's folder, never drive the phone while someone uses it.

| Check | Good | Else |
|---|---|---|
| Detector, 5 scans of the same scene before and after: finds, windows, dropped frames, "Hold on, catching up", `torchLagFrames`, lens | no difference beyond the spread of the 5 before | `room.sharp` off |
| Building the picture | 6 s; limit 10 s | 6144, then 4096 wide |
| Seam step, 90%, in a bright, a dim and a plain room | 8 px or less | plain seam; over 20: discs |
| Entry; seal and open | 3 MB; 1.5 s | q80, then narrower |
| First picture after a scan / of a stored room | 0.5 s / preview as soon as it is open | |
| Frame time while dragging and flinging | 8.3 ms or less; never over 12 on average | lower density |
| Picture free of bars and panels when the room opens | 65% of the screen or more | |
| Marks sit on the thing they mean | within 2 degrees, 10 finds | bearings as today |
| Memory at the peak of building; after 5 rooms opened and closed | no kill; back to within 30 MB | narrower band |
| Time to heat status 2 and 3 in a full scan | not earlier than on v7 | |
| Look around, 1 minute | level, no jump, nobody unwell | hide the button |
| Both phones: `GL_MAX_TEXTURE_SIZE`, `focalPx`, time source, camera level | written down | |
| **Scan, result, find, report five times in a row** | passes by 30 December | `room.sharp` off |

Test the switch too: with `room.sharp` off the app must behave like v7. Do it all again on the iQOO 16 on 2 January; there, choose by what the camera reports, never by its name.
**If time runs short, drop in this order:** rings (keep discs), zoom steps (keep the double tap), look around. Never drop: inside view, low panels, strip.

## 11. Later

- Headset, both eyes side by side, as an experiment under Developer.
- iQOO 16: a slow second lap after the check with a larger picture size, for floor, ceiling and finer detail; a zoom lens picture laid over a find (`patches`). Whether
  apps may use its zoom lens is not known until we hold the phone. A second stream during the scan only after the before/after test.
- Local arm grid and flow at the seams; matching during the turn; prediction in look around.
- Labels under marks, grouped marks, zoom with one finger, double tap to step in from above, a line about soft pictures, very short windows.
- 60 Hz on the camera screen (first test with the phone's own setting), one Y copy less in the camera, a data key for the vault, preparing the AI's fixed prompt, NPU.

## 12. Not verified

Every time, size and frame rate on the A52s and the iQOO 16. How the arm model does with real hands and furniture: near things will still bend or tear at seams. Speed of the
Keystore on both phones. Texture limit of the A52s. That 188 fits title and tiles in every panel at text scale 1. Links other than the Cardboard, KeyDroid, Expo
modules and Android sensor pages come from the three reports and were not opened again.

## 13. For the owner, in plain words

1. You will stand **inside** your room picture, and it fills the screen. Today the room covers about a fifth of it, or less.
2. The picture will be much sharper: we stop throwing away the detail the camera already takes.
3. It is not a true 4K photo. The file is wider than 4K, but it can only be as sharp as the scan's camera frames.
4. You can zoom in and out with two fingers, a double tap or buttons, up to about 2.4 times.
5. "Look around": hold up the phone, turn, and the room turns with you. That is our VR feeling, and it needs no glasses.
6. A strip under the picture shows every direction and jumps from find to find with one tap.
7. The panels open low, so the picture has the space. Pull them up for the details.
8. "From above" stays as the overview.
9. The app should run cooler and smoother: less drawing during a scan, and no work done twice where we can prove the result stays the same.
10. No headset mode for this final: we have no depth, so it would be a flat picture close to your eyes, and it needs a viewer.
11. No floor and ceiling yet: the camera sees only a band of the walls in one turn. We show the rest dark and say so.
12. Rooms you scanned before stay as they are. Scan them again for the sharp picture.
13. The iQOO 16's zoom lens is planned, not promised: we must first hold the phone and see what it lets apps use.
14. How the app finds things doesn't change, and one switch brings back today's version if anything is unsteady on 30 December.
15. None of this has been tried on a phone yet. The numbers above are goals until we measure them.
