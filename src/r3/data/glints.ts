// Turns what the native scans return into finds to store. The verdict comes from verdict.ts and nowhere else. Pure.
import type { AnalysisResult, RoomResult, Spot } from '@glint';

import type { Direction, Heading, Observation, PhotoKind, Verdict } from './types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { cutAt } from '../photoMath.ts';
// @ts-ignore TS5097: the same
import { closeUpVerdict, type Part, verdictsOf } from './verdict.ts';

/** One thing to store. Pictures are data URIs until the vault has them. */
export type NewGlint = Pick<Observation, 'score' | 'band' | 'direction' | 'reasons' | 'features' | 'windows'> & {
  verdict: Verdict;
  photos: { kind: PhotoKind; uri: string }[];
  cropAt?: Observation['cropAt'];
  otherShine?: Observation['otherShine'];
  elsewhere?: Observation['elsewhere'];
  onPicture?: Observation['onPicture'];
  /** it gave off light by itself, in the dark sweep */
  glow?: true;
};

const crops = (s: Pick<Spot, 'cropLit' | 'cropUnlit'>): NewGlint['photos'] => [
  ...(s.cropLit ? [{ kind: 'torchOn' as const, uri: s.cropLit }] : []),
  ...(s.cropUnlit ? [{ kind: 'torchOff' as const, uri: s.cropUnlit }] : []),
];

/**
 * The finds of one room sweep. `spot0` is where the spot's 0 degrees points; after a pause that is not where this sweep
 * started. Without a comparable heading the sweep's own start is used.
 */
export function glintsOfSweep(r: RoomResult, heading: Heading | null, spot0: Heading | null = heading): NewGlint[] {
  const verdicts = verdictsOf('room', r.spots);
  const base = spot0 && heading && spot0.session === heading.session ? spot0 : heading;
  const shift = base && heading ? heading.bearing - base.bearing : 0;
  return r.spots.flatMap((s) => {
    const verdict = verdicts.get(s.id);
    if (!verdict) return [];
    const direction: Direction = { rel: wrap(s.relBearing + shift), elevation: s.elevation, heading: base };
    // The picture's 0 is where this sweep started, so it shifts in the same way
    const onPicture = known(s.picRel) && known(s.picElevation) ? { rel: wrap(s.picRel + shift), elevation: s.picElevation, ...(known(s.metres) ? { metres: s.metres } : {}) } : null;
    return [{ verdict, score: s.score, band: s.band, direction, reasons: s.reasons, features: s.features, windows: s.windows, photos: crops(s),
      ...(s.cropGx !== undefined && s.cropGy !== undefined ? { cropAt: [s.cropGx, s.cropGy] as [number, number] } : {}),
      ...(onPicture ? { onPicture } : {}) }];
  });
}

const known = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x);
const wrap = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;

/**
 * The answer of a close-up of one thing. Null = it could not be judged: say so (FIND.couldNotTell), store nothing. `asked`: see
 * closeUpVerdict. When what shone back can't be said to be the find, only the whole picture is kept.
 */
export function glintOfCloseUp(r: AnalysisResult, asked: Part | null = null): NewGlint | null {
  const { verdict, spotId, elsewhere } = closeUpVerdict(r, asked);
  if (verdict === null) return null;
  const s = r.spots.find((x) => x.id === spotId);
  const wide: NewGlint['photos'] = r.overview ? [{ kind: 'closeUp', uri: r.overview }] : [];
  if (elsewhere) return { verdict, score: 0, band: 'none', direction: null, reasons: [], features: null, windows: null, photos: wide, elsewhere };
  if (!s) {
    // Something may still have shone back: the detector judged it, and it wasn't like a lens
    const other = r.spots.length > 0 || (r.ignoredCount ?? 0) > 0;
    return { verdict, score: 0, band: 'none', direction: null, reasons: [], features: null, windows: null, photos: wide, ...(other ? { otherShine: true as const } : {}) };
  }
  return {
    verdict, score: s.score, band: s.band === 'ordinary' ? 'none' : s.band, direction: null, reasons: s.reasons, features: s.features,
    windows: null, photos: [...crops(s), ...wide], ...(s.cropLit ? { cropAt: cutAt(s.x, s.y, r.width, r.height) } : {}),
  };
}

/**
 * Something that gave off light in the dark. Never more than "Not sure": remotes, chargers and motion sensors do it too.
 * Nothing is measured that could rank it, and its direction is only roughly known, so neither is kept.
 */
export const glintOfGlow = (photo: string | null): NewGlint => ({
  verdict: 'unsure', score: 0, band: 'uncertain', direction: null, reasons: [], features: null, windows: null, glow: true,
  photos: photo ? [{ kind: 'dark', uri: photo }] : [],
});
