// Two-light lens test: bands, copy and the verdict (docs/TWO_LIGHT.md §3, §6 Stage D; the Review corrections win).
// Native (TwoLightAnalyzer.kt, mirrored by tools/twolight.py) reports raw measures per spot; everything that
// decides what the screen says lives here, so it is tested on the laptop (tools/twolight.test.mjs).
// Node runs this file directly through type stripping: only `import type`, no enum, namespace or parameter
// properties, and nothing from react-native.
import type { TwoLightCompleteEvent, TwoLightFailReason, TwoLightSpot } from '@glint';

export const TL = {
  MIN_NEAR_SUM: 60,     // 5x5 sum, linear: ~2.4/px over the window; below = noise at ISO 3200 (tune T0/T2)
  Q_LENS: 0.30,         // lens: far ≤ 30% of near after matte normalisation (cat's-eye gone at 19–35° off-axis)
  Q_SHINY: 0.55,        // gloss/matte: ≈1 expected; >0.55 = clearly both lights (half-way, in log terms, between 0.3 and 1)
  Q_CYCLE_AGREE: 0.45,  // a cycle "agrees" with lens if its own q ≤ 0.45 (single cycles are noisier)
  MIN_AGREE: 3, AGREE_FRAC: 0.75, // ≥ 3 cycles and ≥ 75% of valid cycles
  MAX_AREA: 40,         // work px (~160 full-res px): bigger = a surface, not a small lens (stricter than the pipeline's max_area_look 75)
  MAX_CROWD: 2,         // as pipeline max_crowd: many look-alikes nearby = keyboard / fabric / glitter
  MAX_CV: 0.6,          // the near return must repeat; flicker or a moving highlight varies more
  EMISSIVE_FRAC: 0.5, EMISSIVE_PEAK: 15, // bright with the screen dark = its own light
  G_MIN_LENS: 0.3,      // (per review 2) gRaw below this = the far band barely lit this spot: it can't be lens
  MAX_SHOWN: 6,
} as const;

/** Flip to false to hide both entry points (spot.tsx, report.tsx) if the device tests fail. */
export const TL_ENABLED = true;

/** The one caveat every result screen carries. It is the only string allowed to contain "safe". */
export const TL_CAVEAT = "A reflection test can't prove a camera is there, or that a room is safe.";

export type TlBand = 'lens' | 'shiny' | 'unclear' | 'glows';
export type TlSpotDecision = { id: number; band: TlBand; label: string; reason: string; evidence: { k: string; v: string }[] };
export type TlVerdict = 'lens' | 'unclear' | 'shiny' | 'glows' | 'not_seen' | 'failed'; // (per review 4)
export type TlDecision = { verdict: TlVerdict; title: string; body: string; speak: string; caveat: string; footer: string; spots: TlSpotDecision[] };

type Params = { readonly [K in keyof typeof TL]: number };

/** Band labels for the per-spot Tag (§1: the only labels the result screen may use). */
export const BAND_LABEL: Record<TlBand, string> = {
  lens: 'Behaves like a lens',
  shiny: 'Shiny surface',
  unclear: 'Unclear',
  glows: 'Glows on its own',
};

const RANK: Record<TlBand, number> = { lens: 0, unclear: 1, shiny: 2, glows: 3 };

/** Failure copy (§3 table). `camera` takes the native message as its body; `cancelled` is silent. */
export const FAIL_COPY: Record<TwoLightFailReason, { title: string; body: string; speak: string }> = {
  too_bright: {
    title: 'Too bright for the screen light',
    body: 'Room light drowned out the screen. Turn the lights off or close the curtains, then try again.',
    speak: 'Too bright. Turn the lights off.',
  },
  covered: {
    title: 'The bottom of the screen seemed covered',
    body: 'The far light hardly reached the object. Hold the phone by its sides, keep your fingers off the screen, then try again.',
    speak: 'Keep your fingers off the screen and try again.',
  },
  moved: {
    title: 'The phone moved too much',
    body: 'Rest your elbows or prop the phone on something, then try again.',
    speak: 'Hold still and try again.',
  },
  timing: {
    title: "The test didn't get clean pictures",
    body: 'The screen and camera fell out of step. Try again.',
    speak: 'Something went wrong. Try again.',
  },
  exposure: {
    title: 'The camera kept adjusting itself',
    body: "This phone's front camera wouldn't hold its exposure. Try again. If it keeps happening, this test doesn't work on this phone.",
    speak: "The camera wouldn't hold still.",
  },
  camera: { title: 'Camera stopped', body: '', speak: 'Camera stopped.' },
  no_front_camera: {
    title: 'No front camera',
    body: "This test needs a front camera, and this phone doesn't have one.",
    speak: 'This phone has no front camera.',
  },
  cancelled: { title: '', body: '', speak: '' },
};

const pct = (q: number) => `${Math.round(q * 100)}%`;
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** Cycles whose own q agrees with lens, and how many are needed (≥ 3 and ≥ 75% of the valid cycles). */
function agreement(s: TwoLightSpot, validCycles: number, p: Params) {
  const agree = s.qCycles.filter((v) => v <= p.Q_CYCLE_AGREE).length;
  const need = Math.max(p.MIN_AGREE, Math.ceil(p.AGREE_FRAC * validCycles));
  return { agree, need };
}

/** One spot's band, label, reason and evidence; null when the near return is below the noise floor. */
export function decideSpot(s: TwoLightSpot, validCycles: number, p: Params = TL): TlSpotDecision | null {
  if (s.nearSum < p.MIN_NEAR_SUM) return null;
  const { agree, need } = agreement(s, validCycles, p);
  const evidence = [
    { k: 'FAR ÷ NEAR', v: pct(s.q) },
    { k: 'CYCLES', v: `${agree} / ${validCycles} AGREE` },
    { k: 'NEAR RETURN', v: `+${Math.round(s.nearPeak)}` },
    { k: 'SIZE', v: `${Math.round(s.areaPx)} PX` },
    { k: 'SCREEN DARK', v: `${Math.round(s.darkPeak)}` },
  ];
  // clipping lowers nearSum and raises q, so it never blocks a band; it is only shown
  if (s.clipped) evidence.push({ k: 'OVEREXPOSED', v: 'YES' });
  const out = (band: TlBand, reason: string): TlSpotDecision => ({ id: s.id, band, label: BAND_LABEL[band], reason, evidence });

  // (per review 4) its own light: bright with the screen dark
  if (s.darkPeak >= p.EMISSIVE_PEAK || s.darkSum >= p.EMISSIVE_FRAC * s.nearSum) {
    return out('glows', 'Bright with the screen dark too: its own light (an LED or a screen), or a reflection of another light in the room.');
  }
  const lensLike = s.q <= p.Q_LENS && s.gRaw >= p.G_MIN_LENS && agree >= need
    && s.areaPx <= p.MAX_AREA && s.crowd <= p.MAX_CROWD && s.cv <= p.MAX_CV;
  if (lensLike) {
    // the far search ran out of the frame: rounded gloss whose highlight moved out of view looks the same
    if (s.edgeClipped) return out('unclear', 'Too near the edge of the picture to compare the two lights. Aim it nearer the middle.');
    return out('lens', `Far light returned ${pct(s.q)} of the near light. The test counts under 30% as lens-like and over 55% as shiny.`);
  }
  if (s.q >= p.Q_SHINY) {
    return out('shiny', `Far light returned ${pct(s.q)} of the near light: it reflects both lights, like glass, metal or gloss.`);
  }
  // (per review 1) lens-like at the same place, but a matching highlight sat further along the strip.
  // Checked first: whenever it applies, q is above Q_LENS, so "Between" would always hide it.
  const g = s.g > 0 ? s.g : p.G_MIN_LENS;
  const qLocal = s.nearSum > 0 ? s.farLocal / (g * s.nearSum) : Infinity;
  if (qLocal <= p.Q_LENS && s.q > p.Q_LENS) {
    return out('unclear', 'A matching highlight moved under the far light, like rounded glass or metal.');
  }
  if (s.q > p.Q_LENS) return out('unclear', `Between lens-like and shiny (${pct(s.q)}).`);
  if (agree < need) return out('unclear', `Only ${agree} of ${validCycles} cycles agreed.`);
  if (s.areaPx > p.MAX_AREA) return out('unclear', 'Too big for a small lens.');
  if (s.crowd > p.MAX_CROWD) return out('unclear', 'Many similar spots nearby, like a keyboard or fabric.');
  if (s.cv > p.MAX_CV) return out('unclear', 'Its brightness kept changing.');
  return out('unclear', 'The far light barely reached it.'); // gRaw < G_MIN_LENS (per review 2)
}

/** Lights that glow on their own: glows[] plus glow-band spots that are not already in glows[]. */
function glowCount(r: TwoLightCompleteEvent, glowSpots: TwoLightSpot[]): number {
  const w = r.overviewW ?? 480;
  const h = r.overviewH ?? 640;
  const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot((a.x - b.x) * w, (a.y - b.y) * h) <= 8;
  const extra = glowSpots.filter((s) => !r.glows.some((g) => near(g, s))).length;
  return r.glows.length + extra;
}

function footer(r: TwoLightCompleteEvent): string {
  const exp = r.exposureMode === 'manual' ? 'manual' : 'locked';
  return `${r.validCycles} of ${r.cycles} cycles used · exposure ${exp} · display delay ${Math.round(r.latencyMs)} ms`;
}

/** The whole result screen: verdict, heading, body, spoken line, caveat, footer and at most 6 spots. */
export function decideTest(r: TwoLightCompleteEvent, p: Params = TL): TlDecision {
  const base = { caveat: TL_CAVEAT, footer: footer(r) };
  if (!r.ok) {
    const c = FAIL_COPY[r.reason ?? 'camera'] ?? FAIL_COPY.camera;
    const body = r.reason === 'camera' || !r.reason ? (r.message ?? '') : c.body;
    return { verdict: 'failed', title: c.title, body, speak: c.speak, spots: [], ...base };
  }
  const decided: { s: TwoLightSpot; d: TlSpotDecision }[] = [];
  for (const s of r.spots) {
    const d = decideSpot(s, r.validCycles, p);
    if (d) decided.push({ s, d });
  }
  decided.sort((a, b) => RANK[a.d.band] - RANK[b.d.band] || b.s.nearSum - a.s.nearSum);
  const spots = decided.slice(0, p.MAX_SHOWN).map((x) => x.d);
  const count = (b: TlBand) => decided.filter((x) => x.d.band === b).length;

  const nLens = count('lens');
  if (nLens > 0) {
    return {
      verdict: 'lens', spots, ...base,
      title: 'Behaves like a lens',
      body: `${nLens} ${plural(nLens, 'spot', 'spots')} lit up under the light next to the camera and faded under the far light. Lenses reflect like that. So do eyes, cat's-eye reflectors, reflective tape, and small flat shiny bits facing the screen.`,
      speak: nLens === 1 ? 'Done. One spot behaves like a lens.' : `Done. ${nLens} spots behave like a lens.`,
    };
  }
  if (count('unclear') > 0) {
    return {
      verdict: 'unclear', spots, ...base,
      title: 'Unclear',
      body: 'Something reflected, but not clearly one way or the other. Move a little closer and run it again.',
      speak: 'Done. The result is unclear.',
    };
  }
  if (count('shiny') > 0) {
    return {
      verdict: 'shiny', spots, ...base,
      title: 'Shiny surface',
      body: "What lit up stayed bright under both lights. Glass, metal and glossy plastic reflect like that. A lens facing away from the screen won't show here.",
      speak: 'Done. Only shiny surfaces.',
    };
  }
  const glowSpots = decided.filter((x) => x.d.band === 'glows').map((x) => x.s);
  if (glowSpots.length > 0 || r.glows.length > 0) {
    const n = glowCount(r, glowSpots);
    return {
      verdict: 'glows', spots, ...base,
      title: 'Something glows on its own',
      body: `${n} ${plural(n, 'light', 'lights')} stayed bright with the screen dark: an LED, a screen, or a reflection of another light. Night-vision cameras use infrared LEDs, so check it on the Infrared screen.`,
      speak: 'Done. Something glows on its own.',
    };
  }
  const hint = r.sceneLift < 1.5 ? ' The screen light barely reached anything. Move closer if the object was further than 40 cm.' : '';
  return {
    verdict: 'not_seen', spots, ...base,
    title: 'Not seen',
    body: `Nothing lit up under the near light. A lens facing away, behind dark plastic, or more than 40 cm away can be missed.${hint}`,
    speak: 'Done. Nothing lit up.',
  };
}

/** Short subtitle for the report row after a test, e.g. "1 behaves like a lens". */
export function summaryLine(r: TwoLightCompleteEvent, d: TlDecision = decideTest(r)): string {
  const n = (b: TlBand) => d.spots.filter((s) => s.band === b).length;
  switch (d.verdict) {
    case 'lens': return `${n('lens')} ${plural(n('lens'), 'behaves', 'behave')} like a lens`;
    case 'unclear': return 'Unclear';
    case 'shiny': return 'Shiny surfaces only';
    case 'glows': return 'Something glows on its own';
    case 'not_seen': return 'Not seen';
    default: return d.title || 'Not finished';
  }
}

/** JSON for Glint.twoLightTrace, which logs it as the GLINT_2L `decide` line. Never carries a data URI. */
export function traceJson(r: TwoLightCompleteEvent, d: TlDecision): string {
  return JSON.stringify({
    id: r.testId, verdict: d.verdict, valid: r.validCycles, cycles: r.cycles,
    spots: d.spots.map((s) => ({ i: s.id, band: s.band, reason: s.reason })),
    glows: r.glows.length,
  });
}
