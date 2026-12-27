# GlintGuard – Research Brief (iQOO Builders Cup 2026)

_Compiled 2026-12-17. Sources: team deck (GlintGuard_iQOO_Hack.pdf), iqoobuilderscup.reskilll.com (home + terms), web research._

## 1. The hackathon, as it affects us

| Item | Detail |
|---|---|
| Organiser / sponsor | Reskilll (Newdev Technologies) / iQOO (vivo India) |
| Our track | Smart Living |
| Round 2 (prototype) | Dec 16–20, **submit by Dec 20** on the Reskilll portal: repo + team video (+ deck). Any Android phone is allowed. US$50 AI credits + a mentor. |
| R2 results | Evaluated Dec 21–22, **top 15 announced Dec 22**, RSVP Dec 22–23 |
| Final | Moved to Jan 2–3, 2027 (was Dec 26–27, Bengaluru). 30-hour build clock. iQOO 16 loaned at check-in with **HackTracker** installed. Repo locked at build freeze. |
| Prize pool | INR 30 lakh (split not yet announced) |
| Allowed tools | Public AI tools/models, standard Android tooling, open source with attribution. You can't bring in a finished product; the work must be built during the hackathon window. |

### Scoring (copied from the homepage)
**Round 2 (prototype):** Technical merit & feasibility **35** · Innovation **20** · Business viability **20** · Phone readiness **15** · Presentation, judged on the team video **10**

**Final:** Working solution on iQOO 16 **30** · Use of AI and the phone **20** · HackTracker performance & integrity **10** · Innovation & track fit **15** · Business viability **15** · Pitch **10**
→ "60 of 100 points at the Final are for what the build does on the phone."

HackTracker logs battery, temperature, memory, CPU load, which phone capabilities the app uses, and AI agent steps. It does not read the camera feed or photos.

## 2. What the deck commits us to (summary)
- **Core:** paired torch-on/off frames from 3–5 sideways views. Views are aligned with ORB + RANSAC homography. Glints come from the lit − unlit difference image, then blob detection and tracking on the object.
- **Four cues:** torch_gain, drift (in object coordinates), persistence (views_seen / views_total), and p_lens from a MobileNetV3-Small classifier on 64×64 crops via LiteRT.
- **Fusion:** `score = w1·gain + w2·(1−drift) + w3·persistence + w4·p_lens`, which sorts spots into the bands *Look closer / Uncertain, rescan / Probably ordinary*. Spots that fail the physics cues are dropped before the CNN runs.
- **UX:** six screens (Home → Frame → Guided sweep → Analysis → Ranked result → Close-up & reasons). Haptic and TTS cues. The app never says a room is "safe".
- **Extras:** IR night check (front camera), network check (mDNS/SSDP/ONVIF + RTSP probe), screen-sweep (experimental).
- **Stack:** Kotlin + Compose, Camera2, OpenCV Android, LiteRT, Room. Everything runs on the device with no backend.
- **Targets:** ≥90% lens hit rate on held-out objects · ≥50% fewer false alarms than a brightness-only baseline · ≤10 s per object · <1 s scoring time · 0 bytes leaving the phone.
- **Finale demo:** a judge hides an inactive camera module among shiny decoys, and only the lens gets flagged.

## 3. Fact-check of the deck's claims
| Claim | Status |
|---|---|
| NCRB: 1,451 voyeurism cases in 2023 | ✅ Confirmed by a secondary source (Media India). 2021 had 1,513. |
| SweepLED, ACM MobiSys 2026 (KAIST/NUS/SMU) | ✅ Real. 15-LED phone case (~US$7), Faster R-CNN, **93.9% accuracy** on 12 hidden cameras + 18 reflective decoys, ~4.5 s per object. |
| iQOO 16: 50 MP OV50Q main + 3x periscope | ✅ OV50Q main confirmed. The 3x periscope is confirmed, but sources disagree on its sensor (Sony LYT-600 vs IMX882). SoC: **Snapdragon 8 Elite (Extreme) Gen 6**, OriginOS 7. |
| "Runs on the Snapdragon NPU via LiteRT" | ⚠️ **Risk.** LiteRT's Qualcomm (QNN) accelerator officially lists only up to **8 Elite Gen 5 (SM8850)**, and I found no Gen 6 listing. Keep the GPU/CPU path as the default. A 64×64 MobileNetV3-Small runs in about 1–3 ms on CPU anyway. |
| 3x periscope reachable through Camera2 | ⚠️ **Unknown on vivo.** OEMs often hide physical tele IDs from third-party apps. The best bet is `CONTROL_ZOOM_RATIO = 3.0` on the logical camera, which usually switches to the tele lens automatically. Fallback (already in the deck): crop from the 50 MP main sensor. |
| Torch strength ramp | ⚠️ `FLASH_STRENGTH_LEVEL` exists from API 35, but it only works if the HAL reports `FLASH_INFO_STRENGTH_MAXIMUM_LEVEL > 1`. Check this at runtime and treat it as optional. |

## 4. Prior art the judges may bring up
- **LAPD (NUS + Yonsei, SenSys 2021):** uses the phone's ToF laser and lens-sensor retroreflection. **88.9%** detection with 379 users, but it takes about 1 minute per object and needs a ToF sensor. This is the best-known phone-only system, and **the deck doesn't mention it. Add it.**
- **SweepLED (2026):** the most accurate (93.9%), but needs extra hardware (an LED case).
- **Consumer "flash" detector apps:** testers report they only work within about 3–4 ft and give many false positives. This is the baseline we have to beat.
- **Our angle:** phone-only, with no extra hardware or ToF. Temporal on/off frames plus several views plus explanations. A ≥90% hit rate puts us next to SweepLED without the case, so it's ambitious. Present it as a target and report the measured numbers honestly.

## 5. Gaps and risks (ranked)
1. **Time.** 3 days to Dec 20 and no code yet. The deck's Day 1 (capture) and Day 2 (data) are already due.
2. **Business viability (20 pts in R2, 15 at the Final) is barely in the deck.** It has only one "Beyond the hackathon" line. Needed: a revenue model (free core scan + B2B "verified room" audits for PGs, hostels and hotels; OEM licensing as an iQOO camera mode; campus safety-cell partnerships), market size (Indian PG/hostel market, women travellers), and a go-to-market plan.
3. **Syncing the torch with frames is the biggest technical risk.**
   - `FLASH_MODE_TORCH` set per request lands with pipeline latency, and with a rolling shutter you get half-lit frames.
   - Mitigations: manual exposure (`CONTROL_AE_MODE_OFF` + fixed ISO/shutter), read `FLASH_STATE` from `TotalCaptureResult`, and also label frames lit/unlit by their mean-brightness jump. Throw away the transition frames.
   - Some devices switch the torch off on still captures (Google issue 228272227), so use a repeating stream (YUV ImageReader), not still captures.
4. **Test hardware.** You need real lenses. Cheap options: ESP32-CAM (OV2640, about ₹400–600), a USB webcam taken apart, or an old phone (its rear camera is a real lens with a sensor). Decoys: screws, coins, glossy plastic, glass, LEDs.
5. **"Use of AI and the phone" (20 pts) plus HackTracker logging "AI agent steps".** The organisers are promoting local LLMs. The CNN alone may look thin. One option for the Final: an on-device small LLM/VLM (e.g. Gemma via LiteRT-LM) that writes the evidence-card explanation and a guided next-steps report. Not for R2.
6. **HackTracker (10 pts).** Battery, temperature and CPU are measured. Keep frame processing at low resolution, process only the ROI, and avoid holding 50 MP frames.
7. **Scope.** IR check, network check and screen-sweep are nice extras. Only the core optical scan matters for R2.

## 6. What R2 needs to show (Dec 20)
- A working APK on any Android phone: object scan → ranked glints → close-up + reasons.
- A brightness-only baseline compared with GlintGuard on a small labelled set (even 30–50 scans), with misses shown.
- Team video (10 pts): a 60–90 s demo plus the "why it's not just a torch" explanation.
- Repo + README. Updated deck with business slides and LAPD added to prior art.

## 7. Public datasets (searched + verified 2026-12-18)

**Bottom line:** no public dataset has phone-torch ON/OFF pairs or multi-view captures of hidden-camera lenses with
labelled decoys. Every optical hidden-camera paper (LAPD, SweepLED, Sensors 2022 cat's-eye CNN) built private data.
So our own scans are required for evaluation; public data can only supplement the planned crop classifier.

| Dataset | Licence | Fit | Use |
|---|---|---|---|
| Watching the Watchers, camera retro-reflections (UW–Madison, Optics Express) — https://datadryad.org/dataset/doi:10.5061/dryad.6t1g1jx64 | CC0 (data), MIT (code) | Medium | Only public source of real camera-lens cat's-eye glints (lab probe, not phone torch; 12.45 GB; Dryad login). Positive crops / physics sanity check. |
| LAPD "Extra material" MTurk baseline videos (SenSys 2021) — https://bit.ly/lapd-sensys | Not stated | Medium | Household objects with a 1.5 mm pinhole camera, blinking-LED viewfinder (lit/unlit), handheld views. Small internal eval only (no redistribution). |
| HeatDeCam (CCS 2022) — https://heatdecam.github.io | Not stated; by email | Low | Real disguised spy cameras in rooms, but thermal-first, no torch glints. |
| Roboflow Universe "hidden/spy camera" sets (e.g. dharva/spy-camera ~9.4k imgs; hidden-camera-detection-udrw8 766 imgs) | Mostly CC BY 4.0 per listings (pages 403, unverified) | Low | Ambient photos of camera bodies; possible future "where to look" object detector, not glint classification. |
| FAID flash/ambient pairs, Multi-Illumination (CC BY), SHIQ/PSD specular sets | Mixed (some non-commercial) | Low | Only as glossy-highlight decoy crops; no lenses, flash not co-located with camera. |
| Method refs (no data): SweepLED/Hide-and-Sweep (MobiSys 2026), Sensors 2022 22(18):7053 cat's-eye CNN (64×64 crops, 1:1 cat's-eye vs specular) — https://mdpi.com/1424-8220/22/18/7053 | — | — | Cite to justify the crop-classifier design. |

Synthetic option: Mitsuba 3 (BSD) can render torch ON/OFF pairs of a lens+sensor (true cat's-eye) next to screws/plastic/LEDs.
