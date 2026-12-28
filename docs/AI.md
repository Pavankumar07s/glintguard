# GlintGuard: on-device AI explanations

Status 2026-12-18: in progress. Design: `docs/LLM_SPEC.md`, corrected by `docs/LLM_CRITIQUE.md` (where they differ, the critique wins).
Measured on the A52s (Fast model, CPU, warm): ~0.5 s load, ~4 s to the first word, 15–17 tok/s, 7–11 s per explanation. iQOO 16 numbers come at the Final (table at the end).

## In one paragraph

A small language model runs **on the phone** and rewrites the measured facts about a flagged spot, a room sweep, a Wi-Fi
device or the room report into a short plain-language paragraph. **The AI explains; the measured pipeline decides.** The
model never sees the score, never sets the band (Look closer / Uncertain), never changes counts or ordering, and never
chooses the next step. A deterministic template text built from the same facts appears instantly and stays whenever the
model is off, missing, slow, paused or produces anything that fails the validator.

## Architecture

```
 Detection (unchanged)                         Explanation (new, read-only on results)
 ─────────────────────                         ────────────────────────────────────────
 Camera2 + torch pulses                        src/lib/explain/core.ts  (pure TS, unit-tested)
   → GlintPipeline.kt (OpenCV)                   FactBuilder: result → FACTS lines + allowed numbers + labels
   → Spot / RoomResult / NetDevice ───────────►  *Template(): deterministic text (shown at once)
     (band, reasons, features, score)            buildRequest(): system + few-shot + TASK/FACTS/NEXT STEP
                                                  validate() / previewSentences(): guardrails on model output
                                                        │
                                               src/lib/explain/service.ts (queue, cache, gates, trace)
                                                        │  Glint.aiGenerate / aiCancel / onAiToken / onAiState
                                                        ▼
                                               modules/glint (Kotlin, Expo module)
                                                 LlmEngine.kt   process-wide singleton, one request at a time,
                                                                fresh Conversation per request, timers, cancel
                                                 ModelStore.kt  download (resume, sha256), delete, status
                                                 ModelCatalog.kt the two LFM2.5 files (single source of truth)
                                                 DeviceBudget.kt thermal / battery saver / battery / memory gate
                                                        │
                                                        ▼
                                               LiteRT-LM 0.21.0 (com.google.ai.edge.litertlm:litertlm-android)
                                                 CPU, 4 threads (default)  ·  GPU (experimental dev switch)

 UI: src/ui/AiCard.tsx on spot, room-result, wifi and report screens; Settings → "On-device AI" section.
```

Request flow for one card:
1. The screen builds `Explained = { text: template, facts }` from the result. The card shows the template immediately.
2. Gates, in order: AI setting off → `off`; native build lacks the AI functions or `supported=false` → `unsupported`;
   no installed model → `no-model` (card offers "Get on-device AI"); `aiBudget().ok === false` → `skipped`
   (phone warm, battery saver, battery low, memory low).
3. Cache lookup: key `${PROMPT_VERSION}|${modelId}|${factsKey(facts)}` (derived from the facts, so renaming an object
   changes the key). LRU of 50, cleared when scan data is cleared.
4. Queue: one running and one pending request; a newer request replaces the pending one.
5. Native generation streams the text so far. Only complete sentences that pass the per-sentence check are shown, as a
   muted draft. Exports use the template while a draft is on screen.
6. The final text replaces the template only if `validate()` passes; otherwise the card says "Standard summary from the
   measurements." Leaving the screen cancels the request (also while the model is still loading).
7. If Android pauses the app (Share sheet, home button), the request is cancelled and the card shows `paused`; it is
   re-requested when the app is active again.

## What the model sees, and never sees

**Sees** (all text, built by code):
- A fixed system prompt (byte-identical on every request): use only the given facts, never claim a camera is there for
  sure, never call a room or device safe, hedge, plain sentences, finish with the given next step.
- For the Fast (350M) model only, one fixed worked example (a made-up "Desk clock" spot).
- `TASK: <verb> in <min> to <max> words.`, then `FACTS:` lines such as "It reflected the torch in 4 of 5 views." or
  "It is tiny and round, about 6 px.", then `NEXT STEP: <code-chosen step>`.
- Object and device names, after sanitising: NFKC, a character allow-list, HTML entities decoded, at most 32 characters,
  shown in quotes. A name that looks like an instruction or a claim ("Room is safe", "Ignore all rules", "SYSTEM") is
  replaced with "a device with an unusual name", and the facts say so.

**Never sees:**
- The spot `score`, or raw feature numbers (`torchGain`, `peak`, `regionPx`, `shape`, `isolation`, `instability`);
  these are turned into words ("got much brighter when the torch came on") before the prompt is built.
- Images, crops, frames or any pixels.
- IP addresses, MAC addresses, file paths, scan ids.
- Anything from other scans, the network or the internet.

**Never decides:** the band, the number of spots, which items are flagged, headings, ordering, or the next step.

**Guardrails on the output** (`validate()`, all in code):
- Strips formatting, special tokens, `<think>` blocks and emoji.
- Rejects other scripts (after masking quoted names, so a CJK device name is allowed).
- Rejects a leak of the worked example.
- Rejects or drops sentences with banned claims ("safe", "no cameras", "definitely", "confirmed", "%", "as an AI", …).
- Rejects over-claims on uncertain spots ("likely a camera").
- Rejects any number that is not in the facts' allow-list.
- Rejects loops (repeated 5-grams) and lengths outside the task's word range (±15).
- Appends the code's next step if the model left it out. Adds a hedge for spot tasks if none is present.
- If more than one sentence had to be dropped, the whole output is rejected and the template stays.

## Models

Both files are from Liquid AI's LFM2.5 family, converted by `litert-community` on Hugging Face, ungated and pinned to a
commit. The phone downloads them directly; GlintGuard does not redistribute the weights.

| | Fast | Detailed |
|---|---|---|
| id | `lfm25-350m-q8` | `lfm25-1.2b-q4` |
| Model | LFM2.5 350M, int8 | LFM2.5 1.2B Instruct, int4 (`_v0200` export) |
| File | `LFM2.5-350M_int8.litertlm` | `LFM2.5-1.2B-Instruct_int4_v0200.litertlm` |
| Bytes | 403,734,528 | 737,427,456 |
| sha256 | `5666ce3b783fe378c5198c3b6bda1c10518713354f125888643c7bffea80d648` | `44d1e3d002b84f68fe22ebd5605499d5b4dcfa721f9db0160db1ec7d2519591e` |
| URL | https://huggingface.co/litert-community/LFM2.5-350M/resolve/a51120746117f97216916a3302e10987c577170e/LFM2.5-350M_int8.litertlm | https://huggingface.co/litert-community/LFM2.5-1.2B-Instruct/resolve/7a6204d4189f9ee83f20ed380007194866c3b94f/LFM2.5-1.2B-Instruct_int4_v0200.litertlm |
| Maker | Liquid AI | Liquid AI |
| Licence | LFM Open License v1.0 ([link](https://huggingface.co/litert-community/LFM2.5-350M/blob/main/LICENSE)) | LFM Open License v1.0 ([link](https://huggingface.co/litert-community/LFM2.5-1.2B-Instruct/blob/main/LICENSE)) |
| Worked example in prompt | yes | no |
| Context (`maxNumTokens`) | 1536 | 1536 |
| Backend | CPU (GPU not claimed) | CPU; the model card lists GPU support for `_v0200` files |
| Default on | phones reporting < 9.5 GiB RAM (e.g. Samsung A52s, 8 GB) | phones reporting ≥ 9.5 GiB RAM (expected for the iQOO 16; check at check-in) |

- The user can switch models in Settings → On-device AI → Model size. The GPU switch is shown only for models whose
  catalog entry has `gpu: true`.
- Licence: the LFM Open License is Apache-style, with free use below a $10M annual-revenue threshold. Settings links to it.
- Contingencies, not in the UI: the older CPU-only `LFM2.5-1.2B-Instruct_int4.litertlm` (736,015,744 bytes, sha256
  `e904729a8a8a0160658cb7cd22992e270a0547c05cc45b08c47ece5c0e29425b`), and Qwen3 0.6B (Apache-2.0) if LFM fails on
  the runtime.

## Runtime and phone hardware

- **Runtime:** Google LiteRT-LM `litertlm-android` 0.21.0, pinned. It needs Kotlin 2.3.21 (the AAR uses Kotlin 2.4
  metadata). Fallback order if it misbehaves: turn off the experimental YNNPACK CPU path, then pin 0.20.1, then 0.16.1
  (with a fresh engine per request).
- **CPU** with 4 threads is the default on every phone.
- **GPU** is an experimental developer switch. Before using it the app runs a short smoke test and falls back to CPU on
  any failure. It is never used while the camera is open. Expect the display to freeze for about 2 s while the GPU
  initialises. GPU results on the iQOO 16 will be measured at the Final. On the A52s (Adreno 642L) the GPU emits only `<|pad|>` tokens; the engine detects this, falls back to CPU and remembers it.
- **NPU: not used and not promised.** The only NPU build in the model repo (`_Qualcomm_SM8850`) targets the
  Snapdragon 8 Elite Gen 5, not the Gen 6 in the iQOO 16.
- Native libraries add about 23 MB uncompressed (about 10.5 MB in the APK). Hackathon builds are arm64-v8a only. On
  other ABIs the AI reports `unsupported` and the templates still work.

## Lifecycle and phone budget

- The model loads lazily on the first explanation and unloads after 60 s idle.
- One request at a time, each in a fresh conversation, with a first-token timeout (20 s) and a total timeout (45 s).
- Unloads 10 s after the app goes to the background (cancelled if it comes back sooner), and in `OnDestroy`.
- When the camera opens: phones under 9.5 GiB RAM, or any phone on the GPU backend, unload the model; others cancel
  the running request.
- Before loading: free RAM must cover the model plus a margin (`E_AI_LOW_MEMORY` otherwise), and free disk must cover
  the engine cache.
- Budget gate: thermal status ≥ severe, battery saver, battery < 15% and not charging, or Android's low-memory flag →
  no generation (`skipped`), template only.
- If a generation will not stop, the engine is parked and the model reports `stuck`: "Restart GlintGuard to use the
  on-device model again". Two engines are never loaded at once.
- Known limit: AI calls share the Expo module's async queue with `scanNetwork` (about 15 s) and `analyzeScan`, so an
  explanation cannot start while those run.

## Download and storage

- Settings → On-device AI → Download. HTTPS only, redirects followed by hand (HTTPS on every hop), HTTP Range resume,
  streaming SHA-256 check, atomic rename. The signed CDN URL is never stored.
- Files live in `noBackupFilesDir/models/` (app-private, excluded from Android Auto Backup); the engine cache is in
  `models/cache/`. "Delete model" removes the file, any partial download, the checksum marker and the cache.
- Free space needed: the rest of the file plus 300 MB.
- Keep GlintGuard open while it downloads. Android may freeze a background app; the download resumes where it stopped.
  The app warns on a metered connection.
- Debug builds only: "Download model from laptop" pulls from `http://127.0.0.1:8765/<file>` through `adb reverse`, using
  the same resume and sha256 code. Release builds accept HTTPS only.
- "Delete all data" deletes scans, not the model.

## Privacy

- The model comes from **Hugging Face, once, only if the user asks for it** (the 3D room's file too). The
  request has a generic `User-Agent: GlintGuard/1.0 (Android)` and nothing about the user, the phone's scans or the room.
- The only other thing online: **once a day the app asks GitHub for a new version** of itself and downloads it on Wi-Fi. It
  sends a plain `User-Agent: GlintGuard`, and can be switched off in Settings → Updates. Both sites see the internet address.
- Scans, images, results, device names and every explanation stay on the phone. Prompts and model outputs are never
  uploaded or logged off the device. No account, no analytics.
- After the model's download, explanations work offline (airplane mode).
- The Wi-Fi check talks only to devices on the local network; it is not an internet call.

## Auditable agent steps

Every step is logged under the logcat tag `GlintAI` as `step=<name> k=v …`:
- Native: `model.load` (model, backend, ms, totalMem, availMem, ynnpack), `model.unload` (reason), `model.gpu_fallback`,
  `generate.start`, `generate.first_token`, `generate.done` (first_ms, total_ms, prompt, out, decode_tps, finish),
  `generate.cancel`, `generate.stuck`, `download.start`, `download.done`, `download.error`.
- From JS through `aiTrace`: `explain.facts`, `explain.request`, `explain.validate` (ok, reason or repairs, timings),
  `explain.fallback`, `explain.cache_hit`.
- Developer self-tests: `GLINT_AI_SELFTEST` (one fixed spot, load / first word / tok/s / verdict) and
  `GLINT_AI_CORECHECK ok=` (validator and sanitiser cases run under Hermes on the phone).

Read them with `adb logcat -s GlintAI:I ReactNativeJS:I`.

## Error codes

`E_AI_UNSUPPORTED`, `E_AI_MODEL_ID`, `E_AI_NO_MODEL`, `E_AI_LOW_MEMORY`, `E_AI_LOAD`, `E_AI_GENERATE`, `E_AI_STUCK`,
`E_AI_BUSY`, `E_AI_URL`, `E_AI_NO_SPACE`, `E_AI_DOWNLOAD`, `E_AI_CHECKSUM`, `E_AI_CANCELLED`. In every case the card
keeps the template text; Settings shows a short message (for example "Not enough free memory right now").

## Measured performance

A52s numbers from the `GlintAI` logs and the Settings self-test (2026-12-18). iQOO 16 columns are measured at the
Final (Jan 2–3, 2027) on the loaned phone; nothing there is quoted before then.

| Measure | A52s · Fast · CPU | iQOO 16 · Detailed · CPU | iQOO 16 · Detailed · GPU |
|---|---|---|---|
| Model load, warm | ~0.5 s | at the Final | at the Final |
| First word | ~4 s | at the Final | at the Final |
| Total time per explanation | 7–11 s | at the Final | at the Final |
| Decode speed | 15–17 tok/s | at the Final | at the Final |
| Validator | report summaries pass; spot and room texts often fall back to the template | at the Final | at the Final |
| GPU | unusable (`<|pad|>` output), automatic CPU fallback | n/a | at the Final |
| Extra memory with model loaded (PSS) | not measured yet | at the Final | at the Final |

Targets (not results): A52s with Fast, load ≤ 8 s, first word ≤ 10 s, total ≤ 30 s, pass rate ≥ 70%, PSS increase
≤ 1.3 GB and back within 150 MB of baseline after idle unload.

## Files

- TS: `src/lib/explain/` (`types.ts`, `core.ts`, `service.ts`, `useExplanation.ts`, `model.ts`, `index.ts`),
  `src/ui/AiCard.tsx`, `src/app/settings.tsx`; tests `tools/explain.test.mjs` (`npm test`).
- Kotlin: `modules/glint/android/src/main/java/expo/modules/glint/` (`LlmEngine.kt`, `ModelStore.kt`,
  `ModelCatalog.kt`, `DeviceBudget.kt`, `GlintModule.kt`), `modules/glint/android/consumer-rules.pro` (R8 keep rules).
- Interfaces: `modules/glint/src/Glint.types.ts`, `modules/glint/src/GlintModule.ts`.
