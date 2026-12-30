# GlintGuard — Round 2 pitch material

Round 2 scoring: Technical merit 35 · Innovation 20 · **Business viability 20** · Phone readiness 15 · Video 10.
Every number below is either measured by us (docs/RESULTS.md) or cited. Don't add unsourced market numbers.

---

## Slide: Business viability (new slide for the deck)

**Who pays, and why**

| Customer | What they get | How we earn |
|---|---|---|
| Guests: women travellers, students, couples | Free core object scan, on-device, no account | Free forever (trust + reach). Optional one-time "Room report" export (₹49) |
| PG / co-living / hostel operators | A dated record of what was checked in each room: monthly self-check with the app, report kept on the phone. No badge: a check never proves that a room is safe | ₹99–199 per room per year (SaaS) |
| Hotels & booking platforms | Same workflow + housekeeping checklist; dated record for each room | Per-property subscription / platform partnership |
| Phone makers (iQOO / vivo) | "Privacy scan" mode built into the camera app (works on any phone with a torch + camera, best with the periscope lens) | Licensing per device / feature bundle |
| Campus safety cells, women-safety NGOs, police awareness drives | Training kit + bulk app deployment | Grants / CSR-funded programmes |

**Why now / market signals (cited)**
- Organised co-living in India: about **6.6 million beds of demand vs about 0.3 million beds of stock in 2025**, with inventory heading to about **1 million beds by 2030** (Colliers, via Tribune India / Construction World). Most PG and hostel beds are still informal, which is exactly where trust is lowest.
- Women's travel is growing fast: Scapia reports solo travel by Indian women up **about 9×** year on year (BW Retail World), and Thrillophilia reports women influence **72%** of leisure trips (Outlook Traveller).
- India's NCRB recorded **1,451 voyeurism cases in 2023** (reported cases only).
- Hardware detectors cost money and miss offline cameras: Indian listings run from about **₹95 to ₹9,000**, and RF detectors cannot see cameras that record to an SD card. GlintGuard costs nothing extra, because it uses the phone the guest already carries.

**Cost to serve ≈ ₹0 per scan**: everything runs on the phone, with no servers, cloud AI or data storage. That keeps the free tier free and keeps privacy believable.

**Go-to-market (first 6 months)**
1. Campus pilots with women's hostels and safety cells (students are the first users, and they spread it by word of mouth).
2. 20 PG / co-living operators in one city: free checks with a dated record, then convert to paid.
3. OEM conversation with iQOO: a "Privacy scan" camera mode is the natural home for the feature.

**Moat**: the torch-pulse + multi-view method needs no extra hardware (unlike SweepLED's LED case or LAPD's time-of-flight sensor), and our labelled lens-vs-decoy scan set grows with every audit.

---

## Slide: Results (replace the "targets" box with measured numbers)

Held-out test on the phone (Samsung A52s, pipeline frozen before the scans were taken):

| | Lenses found | False alarms / scan |
|---|---|---|
| Plain torch (brightness only) | 3 / 5 | 9.5 |
| **GlintGuard** | **4 / 5** | **2.5 (−74%)** |

- On-device analysis: **0.14–0.75 s per scan**. **0 bytes** uploaded.
- Honest scope: 10 scans, one room at night, two lens types. Misses are shown, not hidden.

## Tech stack line (deck currently says Kotlin + Compose)

React Native (Expo) UI · native Kotlin module for Camera2 (torch pulsing, locked exposure, per-frame torch state) · OpenCV on-device vision · gyroscope-guided views · haptics + voice · on-device LLM explanations (Liquid AI LFM2.5 through Google LiteRT-LM) · everything on the phone.

## Use of AI and the phone

GlintGuard's detection is measurement, not guesswork: the torch-pulse pipeline (OpenCV, in Kotlin on the phone) decides
every flag and ranks it Look closer or Uncertain. On top of that, a small language model running **on the phone**
(Liquid AI's LFM2.5, 350M on 8 GB phones like our A52s and 1.2B on larger phones, through Google's LiteRT-LM runtime)
turns those measurements into a short plain-language explanation for each spot, room sweep, Wi-Fi device and room
report. **The AI explains; the measured pipeline decides.** The model never sees the score, never changes a band or a
count, and never picks the next step; code checks every sentence it writes (no "safe", no invented numbers, no
over-claims) and falls back to a fixed template if anything fails. It runs on the CPU by default, with an experimental
GPU path (smoke-tested, CPU fallback) that we will test on the iQOO 16; we do not claim NPU use. It loads only when
needed, unloads when the camera opens or after 60 s idle, pauses on low battery or heat, and logs each step
(load, generate, validate, fallback) under one logcat tag, so its cost to battery, heat and CPU can be audited. The
model is downloaded once from Hugging Face; after that it works offline, and scans never leave the phone.
On the A52s (Fast model, CPU): ~4 s to the first word, 15–17 tokens/s, 7–11 s per explanation, while the measured result is on screen at once (docs/AI.md).

---

## Demo video script (75–90 s; Round 2 "team video", 10 points)

| Time | Shot | Voice-over |
|---|---|---|
| 0–8 s | Dark hotel-style room, a bedside clock / charger; text: "1,451 voyeurism cases in 2023 (NCRB). Only the reported ones." | "Hidden cameras turn up in hotel rooms, PGs and hostel washrooms." |
| 8–18 s | Phone torch sweeping the room: many sparkles | "The usual advice is to wave your torch around. But everything shines: screws, plastic, glass. Which one is a lens?" |
| 18–35 s | Screen recording: open GlintGuard → frame the object → tap → step right; show the step bar, the buzz, the dots filling | "GlintGuard pulses the torch on and off while you take a few small steps. A camera lens bounces light straight back, so its glint only appears with the torch, and it stays pinned to the same spot as you move." |
| 35–50 s | Result screen: one orange ring on the hidden lens; tap "Plain torch: 10 bright spots" toggle to show the clutter, toggle back | "A plain torch shows ten bright spots. GlintGuard flags one." |
| 50–62 s | Close-up: torch on / torch off toggle; "Why it was flagged" card | "Every flag comes with a close-up and the reasons: bright only with the torch, dark without it, seen in every view, small and round." |
| 62–72 s | Results table (held-out numbers) + "0 bytes uploaded · analysed in under a second" | "On our held-out test, it found more lenses with 74% fewer false alarms, all on the phone, offline." |
| 72–85 s | Guide screen: leave the area, don't dismantle, report, call 112 | "And it never tells you a room is safe. It tells you where to look, and what to do next." |
| 85–90 s | Logo + "GlintGuard · Xor7 · built for iQOO 16" | — |

**Filming checklist**
- Hide the lens target first: the laptop webcam bezel or a phone camera behind a 3 mm hole in a box or clock. Add decoys nearby: screws, a coin, glossy plastic, a charger.
- Room lights dim, phone at 40–60 cm, slow steps, pause at each buzz.
- Record the phone screen (`adb shell screenrecord /sdcard/demo.mp4`, or Android's screen recorder) and film the room separately with a second phone.
- Do 3 takes and keep the clean one. Keep one honest miss for the finale ("we show misses").

### Sources
- Colliers co-living outlook: https://www.tribuneindia.com/news/business/indias-co-living-market-inventory-set-at-1-million-beds-by-2030-colliers , https://www.constructionworld.in/latest-construction-news/real-estate-news/co-living-sector-to-triple--reach-1-mn-beds-by-2030/73559
- Scapia (solo travel ~9×): https://bwretailworld.com/travel/solo-travel-by-indian-women-surges-9x-survey
- Thrillophilia (72% of leisure trips): https://www.outlooktraveller.com/News/women-now-plan-7-in-10-leisure-trips-in-india-thrillophilia-report-shows
- Detector prices (listings): https://m.indiamart.com/impcat/detective-device.html
- NCRB 2023 voyeurism (via Media India): https://mediaindia.eu/?p=138954
