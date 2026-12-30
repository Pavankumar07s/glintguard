// Where a find is on the small picture of its room, for the orange dot in a report. A small picture comes with the places of the
// finds (Room.thumbLook, from RoomSmall.kt). One from before 29 December 2026 doesn't: those were all drawn from the same place, so
// it can be worked out. Pure: Node runs it directly (tools/r3-report.test.mjs).
import type { ReportView } from '../data/report';
import type { PlaceRecord, ThumbLook } from '../data/types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { placeOn, SMALL_PICTURE } from '../data/records.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { ROOM_PICTURE } from '../data/db.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { BOX, placeInRoom, stageOf } from '../shell/stage.ts';

/** From where the old ones were drawn. Never changes: such pictures can still be on a phone, or in a backup. */
export const THUMB_VIEW = { yaw: -34, pitch: -33, back: 9, lookAt: 0.86, focal: 1.45 } as const;

/** On an old one: 0..1 of the picture. Null = on a wall that the picture leaves out because it would be in the way: then there is no dot. */
export function onThumb(p: { x: number; y: number; z: number }): [number, number] | null {
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  const drawn = near(p.z, 0) || (!near(p.z, BOX.height) && (near(p.x, -BOX.half) || near(p.y, BOX.half)));
  if (!drawn) return null;
  const yaw = (THUMB_VIEW.yaw * Math.PI) / 180;
  const pitch = (THUMB_VIEW.pitch * Math.PI) / 180;
  const fwd = [Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)];
  const d = [p.x + fwd[0] * THUMB_VIEW.back, p.y + fwd[1] * THUMB_VIEW.back, p.z - THUMB_VIEW.lookAt + fwd[2] * THUMB_VIEW.back];
  const depth = d[0] * fwd[0] + d[1] * fwd[1] + d[2] * fwd[2];
  const flat = d[0] * Math.sin(yaw) + d[1] * Math.cos(yaw);
  const x = 0.5 + ((d[0] * Math.cos(yaw) - d[1] * Math.sin(yaw)) / depth) * THUMB_VIEW.focal;
  const y = 0.5 - ((-flat * Math.sin(pitch) + d[2] * Math.cos(pitch)) / depth) * THUMB_VIEW.focal;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [x, y] : null;
}

/** On a new one. Null = it is not to be seen there, or nobody worked out yet where it is (records.ts, smallDone). */
export function onLook(look: ThumbLook, rel: number, elevation: number): [number, number] | null {
  const at = placeOn(look, rel, elevation);
  return at && at[0] >= 0 && at[1] >= 0 ? at : null;
}

/** For ReportOptions.mark. Null = it was not seen from where the picture was made, or that isn't known any more. */
export function markOf(rec: PlaceRecord, findId: string): [number, number] | null {
  const find = rec.finds.find((f) => f.id === findId);
  const room = rec.rooms.find((r) => r.id === find?.roomId);
  if (!room?.thumbId) return null;
  const m = stageOf(rec, room.id).markers.find((x) => x.id === findId);
  if (!m) return null;
  return room.thumbLook ? onLook(room.thumbLook, m.rel, m.elevation) : onThumb(placeInRoom(m.rel, m.elevation));
}

// ---- a picture for this report ----
// The stored small picture is one for the whole room, turned to its most important find. A report can be about any of them, and what
// the guest says about one can change later. So when its find isn't on the stored one, the page gets a picture of its own, turned to
// that find: made when the page opens, held only while it is open, never stored. Storing one for each find would grow with every scan and
// have to be deleted with every room; turning the stored one for each report would change the lists behind it, and again for the next.

/** What such a picture is asked for. */
export type OwnRoom = { pictureId: string; rel: number; elevation: number };
/** What came of it. */
export type OwnPicture = { uri: string; mark: [number, number] };

/** Null = the stored one is the right one: it shows the find, or the find has no place on the big picture, or no side can show it. */
export function ownRoomOf(rec: PlaceRecord, findId: string): OwnRoom | null {
  const find = rec.finds.find((f) => f.id === findId);
  const room = rec.rooms.find((r) => r.id === find?.roomId);
  if (!room?.thumbId || !room.pictureId?.startsWith(ROOM_PICTURE)) return null;
  const m = stageOf(rec, room.id).markers.find((x) => x.id === findId);
  if (!m || markOf(rec, findId)) return null;
  const look = room.thumbLook;
  const first = look && look.v >= SMALL_PICTURE && !look.again && !room.thumbOld && (look.open ?? 0) > 0 ? look.marks[0] : undefined;
  // It was turned to this one already, and couldn't show it
  if (first && placeOn({ ...look!, marks: [first] }, m.rel, m.elevation)) return null;
  return { pictureId: room.pictureId, rel: m.rel, elevation: m.elevation };
}

/**
 * What an open report asks for, looked at again whenever its place changes: the background can turn the stored picture to a more
 * important find while the page is open, and then the find of the page is no longer on it. Asked for once, it stays that.
 */
export const stillOwn = (was: OwnRoom | null, rec: PlaceRecord, findId: string | null): OwnRoom | null =>
  was ?? (findId === null ? null : ownRoomOf(rec, findId));

/** Null = it can't be shown on that one either. Then the page keeps the stored one, without a dot. */
export function ownPicture(made: { thumb: string; look: ThumbLook } | null, of: OwnRoom): OwnPicture | null {
  const mark = made && onLook(made.look, of.rel, of.elevation);
  return mark ? { uri: made.thumb, mark } : null;
}

/** The page with it: what is on the screen and what goes into the PDF both come from here. */
export function withOwn<T extends ReportView | null>(view: T, own: OwnPicture | null): T {
  if (!view || !own || view.record.kind === 'corrected') return view; // that one has no dot
  return { ...view, pictures: view.pictures.map((p) => (p.what === 'room' ? { ...p, ...own } : p)) };
}
