import { router, useIsFocused } from 'expo-router';
import { useEffect, useRef } from 'react';

import { db } from '../../data';
import { links } from '../../screens/links';
import { createOpeners } from './openers';

const openers = createOpeners();

/**
 * Show a find, from anywhere: a row, a marker, "See it", a message. On the room it belongs to its panel opens there; from
 * any other page that room is opened first. A find that isn't there any more does nothing.
 */
export function openFind(placeId: string, findId: string): void {
  if (openers.open(placeId, findId)) return;
  void db.load(placeId).then((rec) => {
    const find = rec?.finds.find((f) => f.id === findId);
    if (find) router.navigate(links.room(placeId, find.roomId, { find: findId }));
  });
}

/** The page of a room: while it is in front, openFind opens the find here. `has` = is it one of this room? */
export function useFindOpener(placeId: string, has: (findId: string) => boolean, open: (findId: string) => void): void {
  const inFront = useIsFocused();
  const latest = useRef({ has, open });
  useEffect(() => {
    latest.current = { has, open };
  });
  useEffect(() => (inFront
    ? openers.add({ placeId, has: (id) => latest.current.has(id), open: (id) => latest.current.open(id) })
    : undefined), [inFront, placeId]);
}
