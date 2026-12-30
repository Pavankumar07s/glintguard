// Makes the small pictures of rooms again: those from before 29 December 2026, those whose room got its distances after the scan,
// those that are only the box of a measured room, those that don't say where each find is, and those on which the find that has
// become the most important one is not to be seen (records.ts, smallDone).
// One at a time, in the background; the lists show the old one until the new one is stored. Pure: Node runs it directly
// (tools/r3-places.test.mjs).
import type { Db } from '../data/db';
import type { ThumbLook } from '../data/types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { drawnMarks } from '../data/records.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { stageOf } from './stage.ts';

/** Between two pictures: the phone has other things to do. */
export const GAP_MS = 400;
/** A camera is open: look again after this. */
export const BUSY_MS = 20_000;

export type MakeSmall = (pictureId: string, marks: [number, number][], open: number) => Promise<{ thumb: string; look: ThumbLook } | null>;

/** One at a time, whoever asks: the background, or a report that is open (report/roomPicture.ts). Two would need twice the memory. */
export function inTurn(make: MakeSmall): MakeSmall {
  let last: Promise<unknown> = Promise.resolve();
  return (...of) => {
    const mine = last.then(() => make(...of));
    last = mine.catch(() => undefined);
    return mine;
  };
}

type Needs = {
  db: Pick<Db, 'load' | 'smallPicturesToMake' | 'renewThumb' | 'thumbFailed' | 'thumbStale'>;
  /** Glint.roomThumb */
  make: MakeSmall;
  after?: (ms: number, run: () => void) => unknown;
};

type Todo = ReturnType<Db['smallPicturesToMake']>[number];
const asked = (marks: [number, number][], open: number) => JSON.stringify([open, marks]);

export function createSmallPictures({ db, make, after = later }: Needs) {
  /** Once per start of the app, whatever comes of it, and again only when it is asked for something else: another find became the first. */
  const tried = new Map<string, string>();
  /** Those that failed since the start. That counts once (SMALL_TRIES): each change of verdict can ask again, and would use up the tries. */
  const failed = new Set<string>();
  let running = false;
  /** something changed while it looked for the next one */
  let more = false;

  /** Is this the first failure since the start? */
  function first(pictureId: string, bad: boolean): boolean {
    if (!bad || failed.has(pictureId)) return false;
    failed.add(pictureId);
    return true;
  }

  /** False = not now. */
  async function one({ placeId, roomId, pictureId }: Todo): Promise<boolean> {
    tried.set(pictureId, tried.get(pictureId) ?? '');
    const rec = await db.load(placeId);
    if (!rec) return true;
    const { marks, open } = drawnMarks(stageOf(rec, roomId));
    tried.set(pictureId, asked(marks, open));
    try {
      const made = await make(pictureId, marks, open);
      if (!tried.has(pictureId)) return true; // it got its distances meanwhile: again, with them
      if (!made) db.thumbFailed(placeId, roomId, pictureId, true);
      else await db.renewThumb(placeId, roomId, pictureId, made, first(pictureId, made.look.again === true)); // no space: the next start tries again
      if (!tried.has(pictureId)) db.thumbStale(pictureId);
    } catch (e) {
      if ((e as { code?: string } | null)?.code === 'E_ROOM_BUSY') {
        tried.delete(pictureId);
        return false;
      }
      if (first(pictureId, true)) db.thumbFailed(placeId, roomId, pictureId, false);
    }
    return true;
  }

  /** The next room whose picture has to be made, and wasn't tried with these finds yet. */
  async function next(): Promise<Todo | undefined> {
    const all = db.smallPicturesToMake();
    const fresh = all.find((r) => !tried.has(r.pictureId));
    if (fresh) return fresh;
    for (const r of all) {
      const rec = await db.load(r.placeId);
      if (!rec) continue;
      const { marks, open } = drawnMarks(stageOf(rec, r.roomId));
      if (asked(marks, open) !== tried.get(r.pictureId)) return r;
    }
    return undefined;
  }

  async function run(): Promise<void> {
    if (running) {
      more = true;
      return;
    }
    running = true;
    more = false;
    let wait = GAP_MS;
    try {
      const todo = await next();
      if (!todo) {
        running = false;
        return more ? run() : undefined;
      }
      if (!(await one(todo))) wait = BUSY_MS;
    } catch {
      // that one was tried; the others still can be
    }
    after(wait, () => {
      running = false;
      void run();
    });
  }

  return {
    run,
    /** Event onRoomShape, with distances. */
    shaped(pictureId: string): void {
      tried.delete(pictureId);
      failed.delete(pictureId);
      db.thumbStale(pictureId);
      void run();
    },
  };
}

const later = (ms: number, run: () => void) => setTimeout(run, ms);
