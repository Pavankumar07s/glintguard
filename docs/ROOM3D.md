# A real 3D room, and only as many rounds as the room needs

Written 28 December 2026 after the first test of version 8. This wins over `docs/ROOMVIEW.md` where they differ.

## 1. What the test showed (Galaxy A52s, one room, 3 rounds)

- Round 1 took 95 s (about 71 views), rounds 2 and 3 took 63 s and 55 s. Always three rounds, whatever was covered.
- `GlintPano: no band: seams 59 px` (limit `SEAM_DISCS` = 20). So the old blurry discs were shown. Only round 1 tries a picture.
- The "room" is an assumed box (`RoomPicture`, `PanoBox`): nothing is ever measured. The owner: "the 3D map is not 3D".
- A webcam lying on the bed, clearly visible, was not reported. Why is not known. Suspects: the list keeps 12 spots and marks 5
  (`RoomProcessor.buildResult`), `maxCrowd`, `maxAreaLook`, `MIN_WINDOWS`, merging by angle.
- 11 AI explanations were skipped because of heat. The phone was at heat level 2 before the test and 3 after it.

## 2. Rules

- The scan keeps working as today when anything here fails: no depth model, no memory, too hot, an old room file.
- Both phones: Galaxy A52s (Snapdragon 778G, 6 GB) and iQOO 16. No code for one phone only.
- Never say a room is safe or fully checked. A distance is an estimate: "about 3 m", never a measurement.
- **No AI model files on the laptop.** The app downloads the depth model on the phone, pinned and checked by hash like the others.
- Real pictures (`data/`, `work/`) are private: never in the repo, a test, or a message.
- Low memory laptop: nobody runs Gradle, an emulator, Blender or Chrome; the coordinator builds. Run `tsc`, `npm test` and Python
  through `flock /home/pavan/Desktop/IQUU/work/check.lock <command>`. Nothing big in /tmp. No adb. No commits or pushes.
- Constants with a reason. What was not tried on a phone is written down as not tried.

## 3. How it works

1. One full turn. The views, their directions and the find positions are kept as today.
2. The band is always made. Parallax of the arm is taken out with distances; where a seam stays, it is cut where it shows least.
   A visible seam is better than the blurry view.
3. A depth model (Depth Anything 3 Small, Apache-2.0, 55 MB, LiteRT) gives relative depth for about 10 to 14 of the kept views.
   They are fitted to one scale over their overlaps. The floor (level, below the phone) and an assumed phone height give metres.
4. Out comes one distance map around the person, on the same grid as the band. The viewer makes a surface from it.
5. The distances also say what could not be seen from here (behind a bed, too far for the torch). Only that asks for another round,
   with a direction and about how many steps.

## 4. Contracts

### 4.1 The distance map (A writes, D reads): `PanoSource.depth: RoomDepth?`, null = none
`class RoomDepth(val w: Int, val h: Int, val mm: ShortArray)`: row by row, unsigned 16 bit millimetres from the eye **along the ray**,
0 = not known. Same frame as the band: column u = rel / 360, rows from `topDeg` down over `heightDeg`. w = 1024 at most.
Rows outside the band are not in it. In the vault entry: magic `GRM3`, the parts of `GRM2` in the same order, then the map as
deflated little endian; the header has `depth: {w, h, bytes, floor, ceil, eye}` in metres (floor negative, both from the eye).
`GRM2` and disc entries must still open.

### 4.2 The layout (A writes, B reads): `RoomResult.layout?: RoomLayout | null`
See `Glint.types.ts`. 72 slices of 5 degrees from the start of the sweep, clockwise, like `SpotVisit.coverage`.

`sure: false` = no floor was found and the size is only a guess: no metres in any sentence and no "far" rounds then.

**Order of events in one sweep:** `analysing` → `roomFinds` (the result without layout and picture, before the depth model is loaded:
JS stores the finds at once, because a graphics driver that crashes ends the app) → `roomPlan` (coverage and layout, before the
picture is joined) → `onScanComplete`. The spots keep their ids from `roomFinds` to the end. `roomResult.depthWhy` says why there are no
distances (`hot`, `memory`, `failed`, `slow`, `absent`, `unsupported`), null = they were measured.

### 4.3 A mark in the room
A find sits on the surface: direction as today (`picRel`, `picElevation`), distance from the map (median of 5 x 5 around it),
`metres` on the spot, null = not known. x, y, z follow from it.

### 4.4 Which rounds (B): pure function `planNext` in `src/r3/scan/plan.ts`
Input: the visits with their coverage, the layout of each, how many rounds were made. Output: finished, or the gap to go to, with
direction from the last spot's start, about how many metres, and why (`missed` = not turned past, `hidden` = behind something,
`far` = too far for the torch). Without a layout one complete turn finishes the scan. At most 3 rounds are asked for, more can be added
by hand. The person can always end it; what was not seen is then named in the result as today.

### 4.5 The view (D)
From above: the surface with what faces away from the camera left out, so one looks into the room. Inside: the same surface, the
camera may move a little (up to about 0.4 m, soft end), which gives real depth. Triangles over a jump in distance are not drawn as
stretched skin. Without a distance map: the view of today.

## 5. Who owns which file

| | Files |
|---|---|
| A, geometry | `RoomPano.kt`, `RoomPicture.kt`, new `RoomDepth.kt`, `DepthModel.kt`, `ModelCatalog.kt`, `ModelStore.kt`, `build.gradle` and `consumer-rules.pro` of the module, `GlintCamera.kt`, `GlintModule.kt`, `tools/test_roompano.py`, new `tools/test_roomdepth.py` |
| B, rounds | `src/r3/scan/**`, `src/r3/data/{scanMachine,copy,types,gaps,records,db,replay}.ts`, `src/r3/screens/**` except RoomScreen and RoomPanels, `tools/r3-{scan,camera,data,places,history,report,other,intro}.test.mjs` |
| C, detector | `GlintPipeline.kt`, `RoomProcessor.kt`, `src/r3/data/glints.ts`, `tools/{pipeline,synth,eval,test_pipeline}.py`, `tools/r3-find.test.mjs` |
| D, viewer | `RoomGlView.kt`, `PanoBox.kt`, `RoomMarks.kt`, `RoomMotion.kt`, new `RoomMesh.kt`, `src/r3/shell/**`, `src/r3/screens/{RoomScreen,RoomPanels}.tsx`, `tools/test_roomview.py`, `tools/r3-{room,shell,native}.test.mjs` |
| Coordinator | `Glint.types.ts`, `docs/`, builds, the phone, commits |

Need a change in someone else's file? Write it in your final report as an exact patch; do not make it.
