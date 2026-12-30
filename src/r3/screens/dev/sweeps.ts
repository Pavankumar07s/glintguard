// What Developer, "Kept room sweeps" shows of roomRebuild's JSON (RoomRebuild.kt), and what its link may start. Pure: Node runs it
// directly (tools/r3-settings.test.mjs).

/** The sweep a link asks for: an id that is there, or 'newest'. Null = nothing to do. Only while test scans are saved. */
export const askedSweep = (build: string | undefined, on: boolean, list: readonly string[]): string | null =>
  !on || !build ? null : build === 'newest' ? (list[0] ?? null) : list.includes(build) ? build : null;

/** What a link may try: how many views the distances are made from, and how long it may take. */
export type Tried = { views?: number; limitMs?: number };
export function triedOf(views: string | undefined, limit: string | undefined): Tried {
  const [v, l] = [Number(views), Number(limit)];
  return { ...(Number.isInteger(v) && v >= 4 && v <= 24 ? { views: v } : {}), ...(l >= 1000 && l <= 120000 ? { limitMs: Math.round(l) } : {}) };
}

export const sweepsWord = (n: number): string => `${n} ${n === 1 ? 'sweep' : 'sweeps'}`;

/** Asked when "Save scans on this phone" goes off, and by "Delete all". Null = nothing is kept, so there is nothing to ask. */
export const sweepsAsk = (n: number): { title: string; body: string } | null => (n === 0 ? null : {
  title: `Delete ${sweepsWord(n)}?`,
  body: 'They hold photos of the room, not encrypted, about 220 MB each. This can’t be undone.',
});

export type Rebuilt = { /** a picture in the vault that no room has */ pictureId: string | null; lines: string[] };

type Json = Record<string, unknown>;
const obj = (x: unknown): Json => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Json) : {});
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const metres = (x: unknown) => { const n = num(x); return n === null ? 'not known' : `${n.toFixed(1)} m`; };

/** Short, one line each: what was used, how long, the seams, the layout, the marks. Every distance is an estimate. */
export function readRebuild(json: string): Rebuilt {
  let r: Json;
  try {
    r = obj(JSON.parse(json));
  } catch {
    return { pictureId: null, lines: ['The answer can’t be read'] };
  }
  const band = obj(r.band);
  const depth = obj(band.depth);
  const lines: string[] = [];
  if (r.error) lines.push(`Error: ${String(r.error)}`);
  const runs = list(depth.ms).flatMap((x) => num(x) ?? []);
  lines.push(r.depth !== 'used' ? `Depth: not used, ${String(r.depth)}` : depth.why ? `Depth: gave up, ${String(depth.why)}`
    : `Depth: ${num(depth.views) ?? '?'} views${num(depth.loadMs) === null ? '' : `, loaded in ${secs(num(depth.loadMs)!)}`}${runs.length > 0 ? `, ${secs(runs.reduce((a, b) => a + b, 0))} in all` : ''}`);
  const times = Object.entries(obj(r.ms)).flatMap(([k, v]) => (num(v) === null ? [] : [`${k} ${secs(v as number)}`]));
  const plan = num(r.planMs);
  if (times.length > 0) lines.push(`Times: ${times.join(', ')}${plan !== null && plan >= 0 ? `. Next place known after ${secs(plan)}` : ''}`);
  // -1 = not known (round2 in RoomPano.kt)
  const known = (k: string) => { const n = num(band[k]); return n === null || n < 0 ? '?' : String(n); };
  if (band.seam !== undefined) lines.push(`Seams: ${known('seam')} px in the middle, ${known('seam90')} px at 90%. Grey levels ${known('differ')} and ${known('differ90')}`);
  const layout = obj(r.layout);
  const slices = list(layout.slices).map(obj);
  if (slices.length > 0) {
    const walls = slices.flatMap((s) => num(s.wall) ?? []);
    const hidden = slices.filter((s) => (num(s.hidden) ?? 0) > 0).length;
    lines.push(`Layout, ${layout.sure === false ? 'the size is only a guess' : 'estimated'}: floor ${metres(layout.floor)}, ceiling ${metres(layout.ceiling)}, walls in ${walls.length} of ${slices.length} directions${
      walls.length > 0 ? `, ${Math.min(...walls).toFixed(1)} to ${Math.max(...walls).toFixed(1)} m` : ''}, something in the way in ${hidden}`);
  } else lines.push('Layout: none');
  const spots = list(r.spots).map(obj);
  if (spots.length > 0) lines.push(`Marks: ${spots.map((s) => `${String(s.id)} ${num(s.metres) === null ? 'not known' : `about ${metres(s.metres)}`}`).join(', ')}`);
  // Only of a sweep with a floor lap. `why` null = it is good enough to be shown (whyNot in FloorPano.kt)
  if (r.floor) {
    const f = obj(r.floor);
    const s = obj(f.signs);
    const mm = (k: string) => { const n = num(s[k]); return n === null ? '?' : String(Math.round(n)); };
    const took = num(f.ms) === null ? '' : `, ${secs(num(f.ms)!)}`;
    lines.push(`Floor: ${f.why === null ? 'shown' : `not shown, ${String(f.why)}`}${took}${
      Object.keys(s).length > 0 ? `. Steps ${mm('seen90')} mm, halves ${mm('apart')} mm apart, ${num(s.area)?.toFixed(1) ?? '?'} m²` : ''}`);
    if (f.room !== undefined) lines.push(`Floor in the room of the app: ${f.room === 'stored' ? 'shown' : f.room === 'none' ? 'no such room found' : `not shown, ${String(f.room)}`}`);
  }
  // The photos from inside, and the room from above made of them. `why` null = made; else the first word says what it stumbled over (RoomFloor.kt)
  for (const [name, x] of [['From inside', r.sphere], ['From above', r.space]] as const) {
    if (!x) continue;
    const p = obj(x);
    const why = p.error ?? p.why ?? p.alone;
    const took = num(p.ms) === null ? '' : `, ${secs(num(p.ms)!)}`;
    lines.push(`${name}: ${p.stored === true ? 'shown' : 'not shown'}${why === undefined || why === null ? '' : `, ${String(why).slice(0, 60)}`}${took}`);
  }
  const pictureId = typeof r.pictureId === 'string' && r.pictureId !== '' ? r.pictureId : null;
  lines.push(pictureId ? `Picture: ${r.sharp === true ? 'sharp' : 'discs only'}` : 'Picture: none');
  return { pictureId, lines };
}
