// The room picture of an open report when the stored one doesn't show its find (mark.ts says why there is one). It takes
// about as long as a small picture in the background, 0.4 s or more on an A52s. Until then the page has the sign that a picture is
// loading in the same frame, so nothing moves. After WAIT_MS it is the stored picture without a dot, for good.
import { useEffect, useMemo, useRef, useState } from 'react';

import type { PlaceRecord } from '../data/types';
import { canMake, makeSmall } from '../shell/start';
import { type OwnPicture, ownPicture, type OwnRoom, stillOwn } from './mark';

const WAIT_MS = 8_000;
/** A camera that is just being closed: ask again after this. */
const BUSY_MS = 500;

const pause = (ms: number) => new Promise<null>((r) => setTimeout(() => r(null), ms));

async function make(of: OwnRoom, live: () => boolean): Promise<OwnPicture | null> {
  while (live()) {
    try {
      return ownPicture(await makeSmall(of.pictureId, [[of.rel, of.elevation]], 1), of);
    } catch (e) {
      if ((e as { code?: string } | null)?.code !== 'E_ROOM_BUSY') return null;
      await pause(BUSY_MS);
    }
  }
  return null;
}

/**
 * `own`: the picture, null = the stored one is right; `waiting`: it is being made. `ready` gives the same picture once that is
 * known, for the PDF. Asked for once at most, when the page opens or as soon as the stored one no longer shows the find, and then
 * kept until the page closes.
 */
export function useOwnRoom(rec: PlaceRecord, findId: string | null): { own: OwnPicture | null; waiting: boolean; ready: () => Promise<OwnPicture | null> } {
  const [of, setOf] = useState<OwnRoom | null>(null);
  // During the render, so that the stored picture is never on the screen without its dot
  const now = useMemo(() => (canMake() ? stillOwn(of, rec, findId) : null), [of, rec, findId]);
  if (now !== of) setOf(now);
  const [got, setGot] = useState<{ own: OwnPicture | null } | null>(null);
  const job = useRef<Promise<OwnPicture | null>>(Promise.resolve(null));
  useEffect(() => {
    if (!of) return;
    let live = true;
    const until = Date.now() + WAIT_MS;
    job.current = Promise.race([make(of, () => live && Date.now() < until), pause(WAIT_MS)]);
    void job.current.then((own) => { if (live) setGot({ own }); });
    return () => { live = false; };
  }, [of]);
  return useMemo(() => ({ own: got?.own ?? null, waiting: now !== null && got === null, ready: () => job.current }), [now, got]);
}
