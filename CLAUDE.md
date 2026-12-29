# Claude instructions for GlintGuard

@AGENTS.md

## If someone asks "where was my friend?" (or "where did Pavan stop?", "continue", "what's the status?")

The person asking is taking over from Pavan, who built GlintGuard solo. Before you answer:

1. Read `docs/HANDOFF.md` in full. It explains the project, what is finished, exactly where work stopped and what to
   do next, in order.
2. Read the newest entry (the last one) under "Status log" in `docs/PLAN.md`.
3. Run `git log --oneline -10` and `git status --short`. Any commit or change newer than the date in HANDOFF.md means
   someone has moved on since; take that into account.
4. Then reply in plain words, in this order:
   - The project in 2–3 sentences.
   - What works today.
   - Where Pavan stopped: the step that was in progress.
   - The next 3 steps, and what the person needs physically (phone, props, a dark room).
   - The deadline.

   Then offer to start step 1. Don't make them read the docs themselves.

Keep `docs/HANDOFF.md` current. When a step finishes, tick it off there and add a dated entry to the "Status log" in
`docs/PLAN.md`, so the next person (or the next Claude session) can pick up from it in the same way.

## Ground rules (learned the hard way; follow them)

- **iQOO 16 first:** when the iQOO 16 is in hand, go through README → "First on the iQOO 16" in order before building or
  changing anything. Stop and fix it if the torch timing or the lens check fails.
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
- **Build on a low-RAM laptop.** Use these Gradle flags, and run builds in the background:
  `cd android && JAVA_TOOL_OPTIONS="-Djava.net.preferIPv4Stack=true" nice -n 10 ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a --no-daemon --max-workers=2 -Dorg.gradle.parallel=false -Pkotlin.compiler.execution.strategy=in-process -Dorg.gradle.jvmargs="-Xmx2048m -XX:MaxMetaspaceSize=512m"`
- **Don't download AI model files to the laptop.** The app downloads the model on the phone.
- **Before saying "done":** `npx tsc --noEmit`, `npm test`, `python3 -I tools/test_pipeline.py`,
  `python3 -I tools/test_closeup.py` and `python3 -I tools/test_twolight.py` all pass.
- **Commits:** small, with clear messages. Don't commit `data/` (photos of real rooms), `dist/` or `android/`
  (generated).
