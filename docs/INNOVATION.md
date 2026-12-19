# GlintGuard: what's new, what isn't, and what to build (research 2026-12-18)

## Why this matters now
- **EFF, 6 Dec 2026:** tested 20 hidden-camera apps and recommended none. Magnetometer "EMF" detection didn't work in any of them, IR viewing found neither test camera, and keyboard keys were flagged as lenses. https://www.eff.org/deeplinks/2026/12/we-tested-20-apps-claim-find-hidden-cameras-they-were-confusing-often-unreliable
- **UCL, SOUPS 2026:** 34 people used 19 detectors and still missed 58.8% of devices (66.7% with no detector). Usability, meaning a clear list and next steps, mattered more than sensing. https://www.usenix.org/conference/soups2026/presentation/polamarasetty

## Not novel (don't claim it)
- Torch or flash glint finding: Glint Finder, many lens-scan apps, LAPD, SweepLED, red-LED finders.
- Looking for IR LEDs through the phone camera.
- Magnetometer "EMF". It's a myth and doesn't work.
- LAN camera fingerprinting: Fing, OPPO ColorOS (DeWiCam, at OS level since 2022).
- "AI" photo scans that flag smoke detectors and vents.
- Combined risk scores; AR markers (Lumos, research).
- BLE detection of smart glasses (Nearby Glasses, 2026).

## Already ours and genuinely open (say this in the pitch)
1. **Telling a lens from a shiny surface across views, with no add-on.** The phone's own motion, tracked by its sensors, varies the viewing angle. SweepLED (MobiSys 2026) needs a $7 LED case to do this and never shipped; LAPD needs a ToF sensor. Cite both as prior art; ours is the phone-only form.
2. **360° room direction map with a guide back to each spot (Find it).** No shipped app does this.
3. **On-device LLM that explains results and gives next steps.** The SOUPS study says this is where users fail. SenseRadar uses cloud Gemini; ours is fully on the phone.

## Status (2026-12-19)
- **#1 Dark Trigger: built** as the Lights-off test (`docs/DARK_TRIGGER.md`). Torch mode (rear) and screen mode (front). The mic click cue was cut for Round 2. Timing logic is tested on simulated cameras; it has not been tried on a real night-vision camera yet.
- **#2 Two-light test: built**, in a front-camera version (`docs/TWO_LIGHT.md`). The torch and the screen face opposite ways, so the two lights are two bands on the screen: one next to the front camera, one at the bottom. It stays hidden (`TL_ENABLED`) if the device go/no-go test fails.

## New ideas, ranked (novelty × feasibility × demo)
| # | Idea | Principle | Shipped anywhere? | Effort | Demo line |
|---|---|---|---|---|---|
| 1 | **Dark Trigger**: make the camera reveal itself | When the room goes dark, night-vision cameras turn on 850 nm IR LEDs and flip the IR-cut filter with an audible click. Torch on: they switch back. The app runs the timed challenge and checks that IR on/off (our live IR detector) and the click (mic, matched filter) follow the light schedule (light sensor + torch). | No phone-only version (CamFirm 2025 needs an RF receiver) | ~1 week, builds on the IR detector | "Lights off… IR came on after 2.3 s, click heard. Torch on… IR off. It reacted to us." |
| 2 | **Two-light lens test** | A lens retroreflects only toward a light right next to it. Light with the torch (beside the lens), then with the bright screen (offset). Lens: shows in the torch frame and disappears in the screen frame. Glossy surface: shows in both. Option: coded torch strength levels (API 33/35). | No | 3–5 days | Split screen: "glint" vs "lens" |
| 3 | **Which way is it looking?** | A lens reflection is visible only within about ±10° of its axis (LAPD). Record where it is and isn't visible during the sweep (orientation, or ARCore poses) and fit the cone. That gives the camera's line of sight. | No (LAPD treats ±10° as a limitation) | ~1 week | AR cone: "this camera sees your bed" |
| 4 | **Wave test over Wi-Fi without capturing traffic** | Send many pings to a suspect camera IP found by the LAN scan. Its replies queue behind its own video upload, so round-trip time rises when you wave or flash the torch. Correlate with a pseudo-random schedule. No root or monitor mode. | No (all papers need sniffing, root or CSI) | 1 week, riskiest | Live chart: the delay jumps every time you wave |
| 5 | **Periscope auto-confirm** (iQOO 16, 3x) | Jump to 3x zoom on a candidate with exposure locked. Check the ring-and-pupil shape and the coating colour (lens coatings reflect purple/green, IR-cut filters red; plain glints stay white). | Partly | 3–5 days, iQOO only | "Confirmed at 3x: lens" |
| 6 | **Sightline risk map + evidence agent** | A vision-language model labels objects with a line of sight to the bed, shower or toilet. An agent decides which test to run next and combines all the evidence into one verdict, which the LLM explains. Gemini Nano 4 (ML Kit Prompt API) officially supports iQOO 13 and 15; iQOO 16 unverified. | Partly (apps claim AI scans) | ~1 week | "Test the smoke detector next: it faces the bed" |
| 7 | **Tamper-evident evidence pack** | A hashed, timestamped bundle: photos, IR clip, click audio, ping chart, LAN fingerprint, for police or the booking platform. | No | 2 days | Export, then show it is tamper-evident |
| 8 | **OEM pitch** | vivo/iQOO could add system-level Wi-Fi traffic detection (OPPO did with DeWiCam). GlintGuard is the optical + AI layer. | n/a | Business slide | |

## Avoid (myth or needs extra hardware)
- Magnetometer "EMF"
- Coil whine
- Polarisation (needs a filter)
- UWB / Wi-Fi RTT ranging to unknown devices (the other device must cooperate)
- Thermal (HeatDeCam needs an add-on)
- EM emanations (CamRadar, ESauron, SpyDir need an SDR)
- mmWave

Put these on a roadmap slide as "with an add-on".

## iQOO 16 hooks (check on day 1)
- **Chip:** Snapdragon 8 Elite (Extreme) Gen 6. LiteRT's NPU list stops at Gen 5, so use the GPU by default.
- **IR blaster:** a possible active IR probe or self-test (`ConsumerIrManager`; third-party access on OriginOS unverified).
- **Hardware:**
  - 3x periscope: `CONTROL_ZOOM_RATIO` / `setPhysicalCameraId`
  - torch strength levels
  - 2800-nit screen as a second light source
  - no ToF, no UWB
- **Day-1 commands:**
  - `adb shell dumpsys media.camera | grep -iE "hardwareLevel|zoomRatioRange|strength|physicalCameraIds"`
  - `pm list features | grep -iE "consumerir|wifi.rtt"`
  - `getprop ro.soc.model`
  - TV-remote test on the front camera

## Patents to respect
- US12423856B2 (U. Oklahoma, 2025): motion + traffic localisation. Idea #4 uses RTT, not sniffed traffic. Check freedom to operate before going further.
- US11423639B2 (Ford, 2022): IR reflectance of a hidden lens's hot mirror (vehicle-focused claims).
