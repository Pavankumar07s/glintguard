// What stands between a person and the first scan: the warning about the blinking light, and the question about the Wi-Fi. Each is
// asked once, and again when its words changed (the versions in data/copyLegal.ts). Pure: Node runs it (tools/r3-legal.test.mjs).

// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { SAFETY, WIFI_ASK } from '../data/copyLegal.ts';

/** 'card': the warning is on the screen. 'ask': it was closed without an answer, and the button brings it back. 'start': nothing is in the way. */
export type Gate = 'card' | 'ask' | 'start';

/** `read`: the version that was understood (settings.safetyRead). `putOff`: the card was closed without an answer. */
export function beforeLight(o: { mode: 'room' | 'object' | 'dark' | 'wifi' | 'twoLight'; read: number; putOff: boolean }): Gate {
  // These two use no light
  if (o.mode === 'dark' || o.mode === 'wifi' || o.read >= SAFETY.version) return 'start';
  return o.putOff ? 'ask' : 'card';
}

/** `read`: settings.wifiRead */
export const beforeWifi = (read: number): 'ask' | 'start' => (read >= WIFI_ASK.version ? 'start' : 'ask');
