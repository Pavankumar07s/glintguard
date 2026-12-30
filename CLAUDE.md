# Claude instructions for GlintGuard

@AGENTS.md

## If someone asks "where was my friend?" (or "where did Pavan stop?", "continue", "what's the status?")

The person asking is taking over from Pavan, who built GlintGuard solo. Before you answer:

1. Read `docs/HANDOFF.md` in full. It explains the project, what is finished, exactly where work stopped and what to
   do next, in order.
2. Read the newest entry (the last one) under "Status log" in `docs/PLAN.md`.
3. Run `git log --oneline -10` and `git status --short`. Any commit or change newer than the date in HANDOFF.md means
   someone has moved on since; take that into account.
4. Look at the project board (see below): who is doing what right now.
5. Then reply in plain words, in this order:
   - The project in 2–3 sentences.
   - What works today.
   - Where Pavan stopped: the step that was in progress.
   - The next 3 steps, and what the person needs physically (phone, props, a dark room).
   - The deadline.

   Then offer to start step 1. Don't make them read the docs themselves.

Keep `docs/HANDOFF.md` current. When a step finishes, tick it off there and add a dated entry to the "Status log" in
`docs/PLAN.md`, so the next person (or the next Claude session) can pick up from it in the same way.
During the Final (2 and 3 January) the comment in the issue replaces both; the Room and show lane updates the two files at hour 16 and at the end.

## The project board: always up to date

Board: https://github.com/users/Pavankumar07s/projects/2 (Todo, In Progress, Done). At the Final the three of us split the work with it and
work at the same time, so a wrong card makes two people do the same thing. For every Claude session, on every laptop:

1. **Before you start:** read the board (`gh project item-list 2 --owner Pavankumar07s --limit 100 --format json`). Take a card that nobody has.
   If it has another person in Assignees, leave it and take another one.
2. **When you start:** move the card to In Progress, put the person in **Assignees** and the git branch in the **Branch** column. No card for the task yet?
   Make one. A card in progress always has both; one without a person is free.
   The person is the GitHub account of whoever sits at the laptop (`gh api user -q .login`); ask if that is not clear, don't guess.
3. **One card = one person = one branch.** Say in the card which files or screens it touches. If two cards need the same file, tell both people first.
4. **When something changes,** change the card in the same step as the push: stuck, waiting for the phone, handed over, or split into two cards.
5. **Done** only when it is pushed and checked. If only a phone test is missing, it stays In Progress with "device test pending".
6. **Phones at the Final:** we expect three iQOO 16, one for each lane. If there is only one, the card of its holder says "has the phone" and only that
   person installs.
7. **At the end of a session** compare the board (status, person, branch) with `git log` and `docs/HANDOFF.md`, and correct whatever is out of date.

Never write personal details, sign-in codes or anything about the rooms we scanned on a card.

### "Let's start the work of my lane" (also "what is my lane?", "start my lane")

At the Final each of the three has a lane: Camera, App, or Room and show. When the person says this, read `docs/FINAL.md` and follow its section
"what Claude does": find the lane from `gh api user -q .login`, pull `master`, read the board, take the first free issue of that lane and start.
Don't ask which task to take. The issues of the lanes already have their person in Assignees: there the **status** says if somebody works on it
(Todo = not started). While working:
- **Know what the others did:** before every task read the board again, and the last comments of issues that were closed or changed since your last look
  (`gh issue list -R Pavankumar07s/glintguard --state all --json number,title,state,updatedAt,assignees`).
- **Tell the others:** start = In Progress and Branch. Finish = one comment with the result and what the other lanes must know, then the merge closes the
  issue and the card goes to Done by itself. Stuck = a comment that says what is missing. Do it at that moment, not at the end of the day.
- Take only issues of that lane, in the order of the **Hours** column, and only when everything after "After:" is met. The exceptions (first hour, extras, slides,
  what to do when nothing is free) are in `docs/FINAL.md`, which wins.
- Change only files of that lane. For a file of another lane, write the request in that lane's issue.
- `git pull` before every task and before every merge; small pull requests into `master`.

## Ground rules (learned the hard way; follow them)

- **iQOO 16 first:** when the iQOO 16 is in hand, the checks in README → "First on the iQOO 16" come first. At the
  Final they are split over the issues of the three lanes: the issues and `docs/FINAL.md` give the order, and laptop parts may start at once.
  Stop and fix it if the torch timing or the lens check fails.
- **Deadlines:** Round 2 is done (top 15). The Final was moved to **2–3 Jan 2027**, on a loaned iQOO 16.
  Prioritise what gets scored: a working APK, the demo video, the deck and the repo.
- **Phone work needs a human.** Stop and give clear, numbered steps whenever a test needs someone to hold the phone,
  aim it, or switch the lights. Never tap or drive the phone over adb while the person is using it.
- **Never `adb push` into the app's folder** (`/sdcard/Android/data/com.redstring.glintguard/files/...`). The folder
  becomes shell-owned and the app silently stops saving. Only `adb pull` from it.
- **Never `adb uninstall` the app.** That deletes the downloaded AI model. Install with `adb install -r`.
- **Design:** the visual design is Pavan's own (`docs/design/*.dc.html`: flat split-circle logo, dark Geist and
  IBM Plex Mono kit, photo storyboard intro). Refine it; never replace it. No gradients, glows or glossy "AI-looking"
  art. A redesign like that was already rejected.
- **Honesty in claims:** the app never says a room is "safe". Results in docs and the pitch are measured numbers,
  not targets. Features not yet tested on a phone are described as "built, device test pending".
- **For tests build with `tools/test_app.sh`.** It makes "GlintGuard R3" next to the real app and changes nothing in this folder. The Gradle line below makes an app
  with the real name and the public key: Android refuses it over the app that we show. Never uninstall because of that.
- **Build on a low-RAM laptop.** Use these Gradle flags, and run builds in the background:
  `cd android && JAVA_TOOL_OPTIONS="-Djava.net.preferIPv4Stack=true" nice -n 10 ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a --no-daemon --max-workers=2 -Dorg.gradle.parallel=false -Pkotlin.compiler.execution.strategy=in-process -Dorg.gradle.jvmargs="-Xmx2048m -XX:MaxMetaspaceSize=512m"`
- **Don't download AI model files to the laptop.** The app downloads the model on the phone.
- **Before saying "done":** `npx tsc --noEmit`, `npm test`, `python3 -I tools/test_pipeline.py`,
  `python3 -I tools/test_closeup.py` and `python3 -I tools/test_twolight.py` all pass, for room code also `tools/test_floor.py` and `tools/test_room*.py`.
  GitHub runs every `tools/test_*.py` and the lint limit (`bash .github/scripts/lint.sh`) on each pull request: no merge before it is green.
- **Commits:** small, with clear messages. Don't commit `data/` (photos of real rooms), `dist/` or `android/`
  (generated).
