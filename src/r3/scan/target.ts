// The room a camera session saves into. When none was chosen it is made at the first thing worth keeping, never before, and
// taken away again when that is discarded. Pure, over the store. Node runs it directly (tools/r3-camera.test.mjs).
import type { Db } from '../data/db';
import type { PlaceType, RoomKind } from '../data/types';

export type Target = { placeId: string; roomId: string };
export type TargetStore = ReturnType<typeof createTarget>;

export function createTarget(db: Db, given: {
  placeId: string | null; roomId: string | null; kind: RoomKind;
  /** of a new place, when the user has said it ("Where are you now?") */
  type?: PlaceType;
}) {
  let now: Target | null = given.placeId && given.roomId ? { placeId: given.placeId, roomId: given.roomId } : null;
  let made: 'place' | 'room' | null = null;
  // "Hotel room: bedroom, then bathroom" is what they chose, so the bathroom is the next room to scan
  const kinds: RoomKind[] = given.type === 'hotel' && given.kind === 'bedroom' ? ['bedroom', 'bathroom'] : [given.kind];
  return {
    get: (): Target | null => now,
    /** Null = the store can't take anything now. */
    ensure(): Target | null {
      if (now) return db.getPlace(now.placeId).rec?.rooms.some((r) => r.id === now?.roomId) ? now : null;
      if (given.placeId) {
        const roomId = db.addRoom(given.placeId, { kind: given.kind });
        if (roomId) [now, made] = [{ placeId: given.placeId, roomId }, 'room'];
        return now;
      }
      // No name: the store calls it "New place". The app can't know where this is, so it doesn't guess.
      const p = db.createPlace({ type: given.type ?? 'other', name: '', rooms: kinds.map((kind) => ({ kind })) });
      if (p) [now, made] = [{ placeId: p.placeId, roomId: p.roomIds[0] }, 'place'];
      return now;
    },
    /** After Discard: what we made goes too, when nothing is in it. */
    async undo(): Promise<void> {
      if (!now || !made) return;
      const rec = db.getPlace(now.placeId).rec;
      const roomId = now.roomId;
      if (!rec || rec.scans.some((s) => s.roomId === roomId) || rec.finds.some((f) => f.roomId === roomId) || rec.checks?.length) return;
      const gone = made === 'place' && rec.rooms.length === kinds.length && rec.scans.length === 0 && rec.finds.length === 0 ? db.deletePlace(now.placeId) : db.deleteRoom(now.placeId, roomId);
      [now, made] = [null, null];
      await gone?.finish();
    },
  };
}
