# The Final, 2 and 3 January 2027: three people, three Claudes, one phone

Who does what is on the [board](https://github.com/users/Pavankumar07s/projects/2) and in the
[issues](https://github.com/Pavankumar07s/glintguard/issues). Start with the overview issue "The Final: who does what, hour by hour".
Why each test matters is in [`IQOO16.md`](IQOO16.md). This page only says how we work at the same time without getting in each other's way.

## The three lanes

A lane is one person with their Claude. **Only the owner changes the files of a lane.**

| Lane | Does | Owns these files |
|---|---|---|
| **Camera** | Torch timing, distance, zoom, torch strength, thresholds, two-light | `GlintCamera.kt`, `GlintPipeline.kt`, `TorchLag.kt`, `CameraProbe.kt`, `ExposureLock.kt`, `ScreenLight.kt`, `TwoLight*.kt`, `src/r3/screens/camera/session.ts`, `src/app/`, `src/r3/screens/dev/`, `tools/pipeline.py`, `tools/eval.py` |
| **App** | Words, voice, AI, Dark mode, leaving and coming back, all screens, report | `LlmEngine.kt`, `ModelStore.kt`, `DeviceBudget.kt`, `GlintView.kt`, everything else in `src/r3/`, `src/lib/` and `src/ui/` |
| **Room and show** | Room scan, view from inside and from above, ring, heat test, results, slides, video | `Room*.kt`, `Floor*.kt`, `Sphere*.kt`, `Space*.kt`, `Pano*.kt`, `LapKeep.kt`, `DepthModel.kt`, `src/lib/findRing.ts`, `src/r3/screens/RoomScreen.tsx`, `docs/RESULTS.md`, `docs/PITCH.md` |

Kotlin files are in `modules/glint/android/src/main/java/expo/modules/glint/`.

- **Shared files:** `GlintModule.kt`, `modules/glint/src/`, `app.json`, `package.json`, `CLAUDE.md`, this page. Change a few lines, merge at once, tell the others.
- **You need something in another lane's file?** Don't change it. Write in that lane's issue what you need, or ask the person next to you.
  Most requests will be for `GlintCamera.kt`: the Camera lane adds them one after the other.

## How a task goes

1. `git switch master && git pull`, then read the board. Take the next issue **of your lane** that nobody has.
2. Assign yourself, move the card to In Progress, fill in **Branch**. Branch from `master`: `cam-…`, `app-…` or `room-…`.
3. Work in small steps. Laptop parts can start any time; phone parts wait for "After:" in the issue and for your turn with the phone.
4. Checks pass → pull request into `master` with `Closes #number` → green → merge → tell the others to pull.
   If a phone test is still missing, write `Part of #number` instead, so that the issue stays open.
5. Merge at least every two hours. Before each merge: `git pull origin master` into your branch. On a conflict, talk to the owner, never guess.

## The phone

- It has one holder at a time. The holder's card says **"has the phone"**. The order is in the overview issue.
- Only the holder installs. Always `adb install -r`, **never uninstall** (that deletes the AI model).
- One laptop builds the APK, from `master`: the one with the release key. An APK signed with another key can't be installed over ours.
  Ask for a build in the issue; several finished branches go into one build.
- Be ready before your turn: the app built, props on the table, the steps read. While you wait, take a card with Phone = No.
- Stop gates: torch timing (hour 1), **Decision A** (hour 3). If one says no, all three work on that and nothing else.

## What never goes into an issue, a card or a commit

This repository is public. No keys, sign-in codes, personal details, or pictures and scans of anybody's room.
**Until the organisers say yes, also no probe output, pictures or measured numbers from the iQOO 16:** write "good" or "not good" in the issue and keep
the numbers in `data/iqoo16/` (never committed), shared from laptop to laptop.
