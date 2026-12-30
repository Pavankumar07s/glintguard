# The Final, 2 and 3 January 2027: three people, three Claudes, three lanes

Who does what is on the [board](https://github.com/users/Pavankumar07s/projects/2) and in the
[issues](https://github.com/Pavankumar07s/glintguard/issues). Start with the overview issue "The Final: who does what, hour by hour".
Why each test matters is in [`IQOO16.md`](IQOO16.md). This page only says how we work at the same time without getting in each other's way.

**To begin, open the project folder in Claude Code and say: "let's start the work of my lane".** Claude knows from the GitHub account whose lane it is.

## The three lanes

A lane is one person with their Claude. **Only the owner changes the files of a lane.**

| Lane | GitHub account | Does | Owns these files |
|---|---|---|---|
| **Camera** | `Pavankumar07s` | Torch timing, distance, zoom, torch strength, thresholds, two-light | `GlintCamera.kt`, `GlintPipeline.kt`, `TorchLag.kt`, `CameraProbe.kt`, `ExposureLock.kt`, `ScreenLight.kt`, `TwoLight*.kt`, `MotionTracker.kt`, `YuvUtil.kt`, `ScanStore.kt`, `AppUpdate.kt`, `src/r3/screens/camera/session.ts`, `src/app/` (also the Developer page `settings.tsx`), `src/r3/screens/dev/`, `tools/pipeline.py`, `tools/eval.py`, `tools/scanio.py`, `tools/*.sh` |
| **App** | `ekanshvcpkg` | Words, voice, AI, Infrared mode, leaving and coming back, all screens, report | `LlmEngine.kt`, `ModelStore.kt`, `ModelCatalog.kt`, `DeviceBudget.kt`, `DeviceState.kt`, `GlintView.kt`, `IrDetector.kt`, `DarkSession.kt`, `NetScanner.kt`, `ReportPdf.kt`, `Vault.kt`, `ScanNotice.kt`, `ScanTile.kt`, `Widgets.kt`, `AppLock.kt`, `SpeechIn.kt`, everything else in `src/r3/` (also `data/copy.ts` and `CameraScreen.tsx`), `src/lib/` and `src/ui/`, `assets/voice/` |
| **Room and show** | `abhinav-genx` | Room scan, view from inside and from above, ring, heat test, results, slides, video | `Room*.kt`, `Floor*.kt`, `Sphere*.kt`, `Space*.kt`, `Pano*.kt`, `LapKeep.kt`, `DepthModel.kt`, `TargetLock.kt`, `SceneLock.kt`, `Orientation*.kt`, `src/lib/findRing.ts`, `src/r3/screens/RoomScreen.tsx`, in `src/r3/scan/`: `guide.ts`, `roomScan.ts`, `floorLap.ts`, in `src/r3/shell/`: `RoomStage.tsx`, `FloorWords.tsx`, `roomLook.ts`, `stage.ts`, `smallPictures.ts`, `tools/floorpano.py`, `tools/room*.py`, `tools/test_floor.py`, `tools/test_room*.py`, `docs/RESULTS.md`, `docs/PITCH.md`, `docs/HANDOFF.md`, `docs/PLAN.md` |

To swap lanes, change the accounts in this table and merge that before anybody starts.
Kotlin files are in `modules/glint/android/src/main/java/expo/modules/glint/`.

- **Shared files:** `GlintModule.kt`, `modules/glint/src/`, `app.json`, `package.json`, `CLAUDE.md`, this page, the module's `AndroidManifest.xml`, `tools/*.test.mjs`. Change a few lines, merge at once, tell the others.
- **A file that no lane has:** write in your issue that you take it, then change it.
- **If another document names another order, other hours or other owners** (`README.md`, `IQOO16.md`, `ROOMVIEW.md`, `ROOM3D.md`, `CICD.md`): this page and the issues win.
- **You need something in another lane's file?** Don't change it. Write in that lane's issue what you need, or ask the person next to you.
  Most requests will be for `GlintCamera.kt`: the Camera lane adds them one after the other.

## How a task goes

1. `git switch master && git pull`, then read the board. Take the next issue **of your lane** that is still in Todo.
2. Move the card to In Progress and fill in **Branch**. Your name is on the issues of your lane already; if not, add it. Branch from `master`: `cam-…`, `app-…` or `room-…`.
3. Work in small steps. Laptop parts can start any time; phone parts wait for "After:" in the issue.
4. Checks pass → pull request into `master` with `Closes #number` → green → merge → tell the others to pull.
   If a phone test is still missing, write `Part of #number` instead, so that the issue stays open.
5. Finished: one comment in the issue with the result and what the other lanes must know. That is how the other two Claudes find out.
   No merge needed (only a phone test)? Then Branch is `none`, and you close the issue by hand; its card goes to Done by itself.
   During the Final this comment replaces the entries in `HANDOFF.md` and `PLAN.md`. The Room and show lane brings both up to date at hour 16 and at the end.
6. Merge at least every two hours. Before each merge: `git pull origin master` into your branch. On a conflict, talk to the owner, never guess.

## "Let's start the work of my lane": what Claude does

1. `gh api user -q .login` → the lane in the table above. No match: ask.
2. `git switch master && git pull`. Read this page, the overview issue and the board.
3. Is the laptop ready (issue "all three laptops ready")? If not, do that first.
4. **Before the Final has begun:** only that issue, then read the issues of the lane and tell the person what they will need. Write code for the Final ahead
   of time only if the organisers' answer in the issue "questions for the organisers" allows it.
5. **At the Final:** say in a few lines what the lane does now, what comes next and what the person has to hold or fetch. **Hour 0, every lane:** first do the part
   "On every phone" of #6 on your own phone and write the result there, although it is an issue of the Camera lane.
   Then take the first open issue of the lane in the order of the Hours column whose "After:" is met, and start. Do the laptop part of the next one while the
   person tests. Issues marked "Optional" start only when the Decision B comment in #5 names them.
   **Nothing free? Never wait.** In this order: the laptop part of a later issue, a repair that another lane asked for, trying the newest `master` on your phone.
   The Room and show lane also has #26: its Hours say "in between", so every other free issue comes before it.
6. After each issue: comment, merge, pull, read what the others finished, go on with the next one without being asked. From hour 3 look at #10 before every issue: no answer yet = go on,
   "no" = do what "The phones" below says for your lane. Stop at Decision B until the choice is written in #5, at anything that needs a person's hands, and before
   anything that can't be undone.

## The phones

We expect **three iQOO 16, one for each lane** (to be confirmed by the organisers).

- **First hour, all three phones:** install the same APK, switch on "Save scans on this phone", run the torch sync test, write "good" or "not good" in #6. Phones of one kind can still differ. The APK is
  on all three laptops before the Final (#7), so nobody waits for a build.
- After that every lane tests on its own phone, whenever it wants.
- **The app that we show** is "GlintGuard", signed with the release key. Only the laptop with that key builds it, from `master`; the other two get the file
  from there. Always `adb install -r`, **never uninstall** (that deletes the AI model). If Android refuses an install: stop and ask the Camera lane.
  How it is built, in a second clone that is used for nothing else and from which nothing is ever committed (`RELEASE_ENV` = the file outside the repository, see the top
  of `tools/release.sh`): `git pull`, `npm ci`, `RELEASE_ENV=<file> tools/release.sh pin`, `npx expo prebuild --platform android --no-install`, the Gradle line from
  `CLAUDE.md`, then `RELEASE_ENV=<file> tools/release.sh make android/app/build/outputs/apk/release/app-release.apk <new tag>`. The file is in `dist/release-<new tag>/`.
  Every build needs a new tag. `versionCode` stays the same during the Final, so that the APK before can be put back.
- **For your own tests** build the test app "GlintGuard R3" on your own laptop: `tools/test_app.sh`, then the install line that it prints. It sits next to the real
  one, so nothing gets overwritten. Its switches and models are its own: "Save scans on this phone" has to be switched on there too. Scans of this app:
  `tools/pull_scans.sh r3 data/iqoo16/scans`, then `GG_DATA=data/iqoo16 python3 -I tools/eval.py --debug`.
  It has its own AI model and its own rooms.
- **Decision A** (hour 3) is made on the Camera phone and counts for all. **Yes** = the visible lens is
  the first spot in at least 2 of 3 scans at one distance and zoom. Pinhole, decoys and the lit room are written down separately: they shape the demo and stop nobody.
  If **no**: Camera changes the code, Room and show repeats the distances on its phone and labels the scans, App makes Infrared mode ready as the other demo (#20).
- **Decision B** (hour 10): at most two extras. `Pavankumar07s` writes the choice as a comment in #5 and closes the other optional issues as "not planned".
- From hour 22 one phone is the **demo phone**. The other two get the same APK and are the backup.

**If there is only one phone:** it has one holder at a time, whose card says "has the phone", and only the holder installs. Order: Camera until hour 4,
Room 4-5, App 5-6, Camera 6-9, Room and App 9-10, then in turns of one hour. While you wait, do laptop parts.

## What never goes into an issue, a card or a commit

This repository is public. No keys, sign-in codes, personal details, or pictures and scans of anybody's room.
**Until the organisers say yes, also no probe output, pictures or measured numbers from the iQOO 16:** write "good" or "not good" in the issue and keep
the numbers in `data/iqoo16/results.md` (never committed), shared from laptop to laptop. The chosen distance, zoom and torch level count as numbers too: the issue says
"chosen, ask the Camera lane".
