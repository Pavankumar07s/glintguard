# Round 3 build contract

The Round 3 design (`../round3-handoff/glintguard-handoff/`, read-only) is built **on the existing app** (Expo SDK 58 +
`modules/glint`), on branch `round3-ui`. Approved by Pavan on 2026-12-27: main path first, then everything else; nothing
is dropped for good. The handoff's own docs decide look, motion, wording and behaviour, except where this file says otherwise.

## Rules that never bend
- Never say or imply a room is safe, clear or camera-free. Never show a made-up result, count, distance, size or progress.
- If something can't be measured, leave it out (no distance, no "Opening 1.8 mm", no "seen from 2 sides" unless true).
- Quiet by default: no spoken words or found/arrive sounds about a find unless "Say finds out loud" allows it.
- Sample names (Harbour Hotel, Casa Olive, Room 412, IPCAM-3F2A) never appear in the app outside the practice room.
- Nothing leaves the phone unless the user presses a button that says so. Don't log names, pictures or places.
- The measured pipeline (GlintPipeline, RoomProcessor decisions, thresholds, torch timing) is not changed by UI work.

## Decisions where the handoff can't be followed as written
1. **No ARCore on the main path.** Our detector needs full Camera2 control (locked exposure, per-frame torch), which ARCore
   does not share, and Google lists the iQOO 16 only in its China table. Orientation comes from the gyro (`OrientationHub`).
   ARCore distances and depth rooms are a later, optional milestone.
2. **Verdict words** (measured on our 10 labelled scans, `docs/RESULTS.md`): all flags were right 9 of 24 times; the single
   strongest spot of a close-up scan with score >= 0.85 was right 7 of 7. So:
   - `likely` = close-up (object) scan, band `look_closer`, the strongest spot of that scan, score >= 0.85.
   - every other `look_closer` or `uncertain` spot, and **every** room-sweep spot = `unsure` ("Not sure").
   - `fine` = a close-up scan of that thing ended with no flagged spot.
   A room find becomes `likely` only after "Look closer" runs a close-up scan. One constant, one function, unit-tested.
3. **Spots.** One spot = one native room sweep. Spot 1 = full circle. Spots 2 and 3 = 124 degrees centred on where the person
   faces when they press "I'm there" (JS calls `finishScan()` when those bins are covered). No arrow or distance to the next
   spot: the card says where to stand and the shutter means "I'm there".
   A spot where the native side measured that the torch barely shows (`SpotVisit.torchWeak`) never counts as "Nothing found",
   and a close-up like that has no answer.
4. **Coverage** is the native 36 bins of 10 degrees, drawn as 72 bars. It is direction coverage; say "turned past", not "every surface".
5. **Same thing seen from two spots** can't be matched without positions, so finds are kept per spot and "Seen from" says 1 side.
6. **The room picture** is made from our own frames, painted on a box of assumed size: caption "Shape is approximate".
   If there are too few frames, show the flat direction map. Never the sample rooms, except in onboarding and practice.
7. **Object mode** keeps the 3 to 5 small sideways steps our result depends on; the pill gives the step.
8. **On-device AI stays** (20 points at the Final): the existing `AiCard`/`useExplanation` text fills the "Marked because" part
   of a find and the summary of the report, with the template fallback. It still never sees the score or picks a verdict.
9. Onboarding step 2 says "There's a camera in this practice room", so nobody thinks it means their own room.
10. Emergency number: India first (112; 1091 women's helpline), country is a choice, guessed from SIM/network only.

## Layout
```
src/r3/tokens.ts        generated tokens (K colours, R radius, S space, Z size, TYPE, SPRING, EVENTS)
src/r3/parts/           design parts, one file each, exported from parts/index.ts
src/r3/fx.ts            fx(name, opts): sound + vibration by event name; quiet rules
src/r3/springs.ts       useSpring/springTo with the token springs (RN Animated; no new dependency)
src/r3/data/            types.ts, db.ts (persistent store), verdict.ts, scanMachine.ts, copy.ts
src/r3/shell/           the frame of every screen: top bar, room stage, panels, back, captions, permission. How to use it: shell/index.ts
src/r3/scan/            the running scan, without drawing: sweepDriver (one native sweep at a time), roomScan, closeUp, guide, words
src/r3/panels/          find (056 to 059) and safety (064 to 069, 072): panels over a room. How to use them: the index.ts of each
src/r3/report/          the page of a report, its summary and the dot on the room picture
src/r3/screens/         screen bodies; src/app/*.tsx are thin routes
src/r3/screens/intro, practice   the first minute and the practice room; their pictures are made by tools/make_intro_views.py
src/r3/screens/links.ts  every Round 3 route and its parameters (camera: placeId, roomId, resume)
modules/glint/...       native: Fx.kt, Vault.kt, DeviceState.kt, ReportPdf.kt, LiquidView.kt, RoomGlView.kt, RoomPicture.kt
```
Old screens stay reachable under Settings → Developer until their replacement is checked on a phone.
No new npm or Gradle dependencies without the owner's OK. `android/` is generated: never edit it. All motion uses springs from
tokens; with "Remove animations" on, jump to the end state. Touch areas >= 48 dp. Every control has a spoken label.
Import `@/r3/...`; the module is `@glint`. Design width 393 dp: stretch widths, keep dp sizes.
