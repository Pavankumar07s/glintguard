// Makes the small pictures of rooms again: those from before 29 December 2026, those whose room got its distances after the scan,
// those that are only the box of a measured room, and those that don't say where each find is (records.ts, smallDone).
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

type Needs = {
  db: Pick<Db, 'load' | 'smallPicturesToMake' | 'renewThumb' | 'thumbFailed' | 'thumbStale'>;
  /** Glint.roomThumb */
  make: (pictureId: string, marks: [number, number][]) => Promise<{ thumb: string; look: ThumbLook } | null>;
  after?: (ms: number, run: () => void) => unknown;
};

export function createSmallPictures({ db, make, after = later }: Needs) {
  /** Once per start of the app, whatever comes of it. */
  const tried = new Set<string>();
  let running = false;

  /** False = not now. */
  async function one({ placeId, roomId, pictureId }: ReturnType<Db['smallPicturesToMake']>[number]): Promise<boolean> {
    tried.add(pictureId);
    const rec = await db.load(placeId);
    if (!rec) return true;
    const marks = drawnMarks(stageOf(rec, roomId));
    try {
      const made = await make(pictureId, marks);
      if (!tried.has(pictureId)) return true; // it got its distances meanwhile: again, with them
      if (!made) db.thumbFailed(placeId, roomId, pictureId, true);
      else await db.renewThumb(placeId, roomId, pictureId, made); // no space: the next start tries again
      if (!tried.has(pictureId)) db.thumbStale(pictureId);
    } catch (e) {
      if ((e as { code?: string } | null)?.code === 'E_ROOM_BUSY') {
        tried.delete(pictureId);
        return false;
      }
      db.thumbFailed(placeId, roomId, pictureId, false);
    }
    return true;
  }

  async function run(): Promise<void> {
    if (running) return;
    running = true;
    let wait = GAP_MS;
    try {
      const next = db.smallPicturesToMake().find((r) => !tried.has(r.pictureId));
      if (!next) {
        running = false;
        return;
      }
      if (!(await one(next))) wait = BUSY_MS;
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
      db.thumbStale(pictureId);
      void run();
    },
  };
}

const later = (ms: number, run: () => void) => setTimeout(run, ms);
