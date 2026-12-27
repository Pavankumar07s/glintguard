// Where a find is on the small picture of its room, for the orange dot in a report. The small picture is always drawn from the
// same place (RoomPicture.kt, thumbnail), so this is the same sum. Pure: Node runs it directly (tools/r3-report.test.mjs).
import type { PlaceRecord } from '../data/types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { BOX, placeInRoom, stageOf } from '../shell/stage.ts';

/** The numbers of thumbnail() in RoomPicture.kt; a test compares them. */
export const THUMB_VIEW = { yaw: -34, pitch: -33, back: 9, lookAt: 0.86, focal: 1.45 } as const;

/** 0..1 of the picture. Null = on a wall that the picture leaves out because it would be in the way: then there is no dot. */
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

/** For ReportOptions.mark. Null = it was not seen from where the picture was made, or that isn't known any more. */
export function markOf(rec: PlaceRecord, findId: string): [number, number] | null {
  const find = rec.finds.find((f) => f.id === findId);
  const room = rec.rooms.find((r) => r.id === find?.roomId);
  if (!room?.thumbId) return null;
  const m = stageOf(rec, room.id).markers.find((x) => x.id === findId);
  return m ? onThumb(placeInRoom(m.rel, m.elevation)) : null;
}
