// Dates and times as the app writes them. Pure, and without Intl: a time is always written in the zone it happened in,
// which may not be the phone's zone any more.
import type { Zone } from './types';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY_MS = 86_400_000;

/** The phone's zone at a moment (summer time included). */
export function zoneAt(at: number): Zone {
  let name = '';
  try {
    name = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  } catch {
    // the offset is enough
  }
  return { name, offsetMin: -new Date(at).getTimezoneOffset() };
}

type Local = { y: number; m: number; d: number; hour: number; min: number; day: number };

function local(at: number, zone: Zone): Local {
  const t = at + zone.offsetMin * 60_000;
  const x = new Date(t);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), hour: x.getUTCHours(), min: x.getUTCMinutes(), day: Math.floor(t / DAY_MS) };
}

const two = (n: number) => String(n).padStart(2, '0');

/** "22:41" */
export function clock(at: number, zone: Zone): string {
  const l = local(at, zone);
  return `${two(l.hour)}:${two(l.min)}`;
}

/** "UTC+05:30" */
export function offsetText(zone: Zone): string {
  const n = Math.abs(zone.offsetMin);
  return `UTC${zone.offsetMin < 0 ? '-' : '+'}${two(Math.floor(n / 60))}:${two(n % 60)}`;
}

export function zoneText(zone: Zone): string {
  return zone.name && zone.name !== 'UTC' ? `${zone.name}, ${offsetText(zone)}` : offsetText(zone);
}

/** "25 December 2026" */
export function longDate(at: number, zone: Zone): string {
  const l = local(at, zone);
  return `${l.d} ${MONTHS[l.m]} ${l.y}`;
}

/** For reports: "25 December 2026, 22:41 (Asia/Kolkata, UTC+05:30)" */
export function fullMoment(at: number, zone: Zone): string {
  return `${longDate(at, zone)}, ${clock(at, zone)} (${zoneText(zone)})`;
}

/** "12 to 18 Dec", "30 Nov to 2 Dec", "3 Dec". Years only when they aren't this year's. `long` = "December 2026". */
export function dateRange(from: number, to: number, zone: Zone, now: number, long = false): string {
  const a = local(Math.min(from, to), zone);
  const b = local(Math.max(from, to), zone);
  const month = (l: Local) => (long ? MONTHS[l.m] : MONTHS[l.m].slice(0, 3));
  const year = (l: Local) => (long || l.y !== local(now, zone).y ? ` ${l.y}` : '');
  const end = `${b.d} ${month(b)}${year(b)}`;
  if (a.day === b.day) return end;
  if (a.y === b.y && a.m === b.m) return `${a.d} to ${end}`;
  return `${a.d} ${month(a)}${a.y === b.y ? '' : year(a) || ` ${a.y}`} to ${end}`;
}

/** Small time in a list: "22:41" today, "12 Dec" before that. */
export function shortWhen(at: number, zone: Zone, now: number): string {
  return local(at, zone).day === local(now, zone).day ? clock(at, zone) : dateRange(at, at, zone, now);
}

/** In the history of a room: "Tonight, 22:41", "Yesterday, 09:12", "12 Dec, 20:05" */
export function historyWhen(at: number, zone: Zone, now: number): string {
  const l = local(at, zone);
  const ago = local(now, zone).day - l.day;
  const day = ago === 0 ? (l.hour >= 18 ? 'Tonight' : 'Today') : ago === 1 ? 'Yesterday' : dateRange(at, at, zone, now);
  return `${day}, ${clock(at, zone)}`;
}

/** Heading of a group of places: "December", or "December 2025" in another year. */
export function monthName(at: number, zone: Zone, now: number): string {
  const l = local(at, zone);
  return l.y === local(now, zone).y ? MONTHS[l.m] : `${MONTHS[l.m]} ${l.y}`;
}
