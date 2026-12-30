# Round 3 build contract

The Round 3 design (`../round3-handoff/glintguard-handoff/`, read-only) is built **on the existing app** (Expo SDK 58 +
`modules/glint`), on branch `round3-ui`. Approved by Pavan on 2026-12-27: main path first, then everything else; nothing
is dropped for good. The handoff's own docs decide look, motion, wording and behaviour, except where this file says otherwise.

## Rules that never bend
- Never say or imply a room is safe, clear or camera-free. Never show a made-up result, count, distance, size or progress.
- If something can't be measured, leave it out (no distance, no "Opening 1.8 mm", no "seen from 2 sides" unless true).
- Quiet by default: no spoken words or found/arrive sounds about a find unless "Say finds out loud" allows it.
- Sample names (Harbour Hotel, Casa Olive, Room 412, IPCAM-3F2A) never appear in the app outside the practice room.
- Nothing leaves the phone unless the user presses a button that says so. Don't log names, pictures or places. The one thing the app
  does online by itself: once a day it asks GitHub for a new version and downloads it on Wi-Fi (`src/r3/update`, can be switched off).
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
3. **Spots.** One spot = one native room sweep. Spot 1 = full circle. **Changed 2026-12-28 (version 9):** there is no
   fixed number of spots. After the full circle the app asks for another place only where something was missed, hidden or too far
   for the torch, at most three times, with an arrow and a number of steps (`src/r3/scan/plan.ts`, `docs/ROOM3D.md`). Without
   distances it ends after one full circle. Such a place = 124 degrees; "I'm there" still starts it.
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
10. Emergency number: India first (112; 181 women’s helpline, corrected 29 Dec from ncw.gov.in), country is a choice, guessed from SIM/network only.

11. **Dark** runs only with a camera of this phone that saw a TV remote (`irFront`, `irBack` in lib/settings.ts), the front one
   first. The sweep shows the live picture with a ring on each glow (white while it
   makes sure, amber once steady), not the design's black page: Pavan's decision, 28 Dec 2026. What glowed is `unsure`, always; a close-up without a shine doesn't clear it. "Nothing glowed" needs about 3 s of a
   dark picture while the phone turns by at least 60 degrees and is not lying down (without a direction sensor that can't be checked, and
   no wording claims a side of the room); otherwise the app says that nothing was checked. **Wi-Fi** names are hints: amber, never a find, and not stored.
12. **History.** Two scans are compared only spot by spot, while the phone kept its sense of direction, and the app says "only marked
   this time", never "new": a lens shines back only within a few degrees. "Not seen yet" is a place that was asked for and skipped,
   or left before it was all round, never "behind the curtain". **Replay** shows when each direction was turned past (`SpotVisit.trail`, kept since this step);
   older scans have no trail and get no wave bar. Nothing can notice or blur people: the app doesn't say it does (a test looks).

## Layout
```
src/r3/tokens.ts        generated tokens (K colours, R radius, S space, Z size, TYPE, SPRING, EVENTS)
src/r3/parts/           design parts, one file each, exported from parts/index.ts
src/r3/fx.ts            fx(name, opts): sound + vibration by event name; quiet rules
src/r3/springs.ts       useSpring/springTo with the token springs (RN Animated; no new dependency)
src/r3/data/            types.ts, db.ts (persistent store), verdict.ts, scanMachine.ts, copy.ts
src/r3/shell/           the frame of every screen: top bar, room stage, panels, back, captions, permission. How to use it: shell/index.ts
src/r3/scan/            the running scan, without drawing: sweepDriver (one native sweep at a time), roomScan, closeUp, guide, words;
                        dark (78 to 80, and the check with a TV remote), wifi (81 to 83)
src/r3/panels/          find (056 to 059) and safety (064 to 069, 072): panels over a room. How to use them: the index.ts of each
src/r3/panels/settings/  Settings and everything under it (084 to 095): settingsPanels() on every page with a TopBar. jobs.ts does the work
                        of "Your data"; data/restore.ts decides what of a backup may come back, data/exportFiles.ts what an export has in it
src/r3/screens/photos/  the photos of a place (096, 097). list.ts and zoom.ts are the pure parts
src/r3/talk/             questions by voice (046 to 049), without drawing: intents (what was asked, never a guess), answers (only from
                        the state of the scan), talk (one turn, begun by a tap). Drawn by screens/camera/Talk.tsx
src/r3/lock/             App lock: LockGate round the whole app (no page is made before the first unlock), lockRules (30 s away).
                        Use useInFront() of the shell, not useIsFocused(), for a camera, a light or the back button
src/r3/outside/          the note about a paused scan (101), kept true from the store, and the widget (103); live.ts: the scan in the camera
src/r3/data/copyDevice.ts    the words of these three
src/r3/data/history.ts, replay.ts, gaps.ts  the comparison (023), the replay (052) and "Not seen yet" (060); drawn by screens/HistoryPanels, Replay
src/r3/screens/WideFrame  round every /r3 page: from 600 dp the places stay beside a place or a room (104). shell/pane.ts says which half a page is in
modules/glint BackEdgeModule.kt  the liquid edge (100). From Android 16 on only: plugins/withBackEdge.js sets the manifest switch from
                        res/values(-v36)/gg_back.xml at prebuild. Leave `predictiveBackGestureEnabled` false: before Android 16 it would make back close the app
src/r3/data/copySettings.ts  their words, with the same rules as copy.ts
src/r3/report/          the page of a report, its summary and the dot on the room picture
src/r3/screens/         screen bodies; src/app/*.tsx are thin routes
src/r3/screens/intro, practice   the first minute and the practice room; their pictures are made by tools/make_intro_views.py
src/r3/screens/HandScreen        "Check by hand" (076, 077). data/checks.ts: its ticks, and the lines of a report about other checks
src/r3/screens/tests/    Lights-off and two-light test, experimental: their logic stays in src/lib. Two-light needs the Developer switch
src/r3/screens/links.ts  every Round 3 route and its parameters (camera: placeId, roomId, resume)
modules/glint/...       native: Fx.kt, Vault.kt, DeviceState.kt, ReportPdf.kt, LiquidView.kt, RoomGlView.kt, RoomPicture.kt
                        SpeechIn.kt (on this phone only), AppLock.kt, SaveFiles.kt, Backup.kt (file format in its header), ScanNotice.kt,
                        ScanTile.kt, Widgets.kt, AppLinks.kt. Vault entries named local.* stay on this phone: not in a backup
```
Old screens stay reachable under Settings → Developer until their replacement is checked on a phone.
No new npm or Gradle dependencies without the owner's OK. `android/` is generated: never edit it. All motion uses springs from
tokens; with "Remove animations" on, jump to the end state. Touch areas >= 48 dp. Every control has a spoken label.
Import `@/r3/...`; the module is `@glint`. Design width 393 dp: stretch widths, keep dp sizes.
