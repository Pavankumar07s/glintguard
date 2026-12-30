// What the widget of the current place says (103). Never a picture, and nothing at all while App lock is on. Pure: Node runs it
// (tools/r3-device.test.mjs).
import type { WidgetContent } from '@glint';

import type { ListedPlace } from '../screens/lists';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { WIDGET } from '../data/copyDevice.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { longDate, zoneAt } from '../data/dates.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { placeTime } from '../data/records.ts';

/** Null = no place. `locked`: App lock is on. */
export function widgetOf(places: readonly ListedPlace[], locked: boolean): WidgetContent | null {
  if (locked) return { title: '', line: '', hidden: true };
  // The newest one, as at the top of Places
  const [p] = places.filter((x) => !x.problem).sort((a, b) => placeTime(b) - placeTime(a) || (a.id < b.id ? -1 : 1));
  if (!p) return null;
  const rooms = WIDGET.rooms(p.rooms.length);
  // Scan goes to the first room that isn't finished. When all are: the camera, for another room of this place
  const next = p.rooms.find((r) => r.status.scannedAt === null || r.status.unfinished);
  return {
    title: p.name, hidden: false,
    line: p.lastScanAt === null ? WIDGET.notScanned(rooms) : WIDGET.scanned(rooms, longDate(p.lastScanAt, p.zone ?? zoneAt(p.lastScanAt))),
    page: `/r3/place/${p.id}`,
    scanPage: `/r3/camera?placeId=${p.id}${next ? `&roomId=${next.id}${next.status.unfinished ? '&resume=1' : ''}` : ''}`,
  };
}
