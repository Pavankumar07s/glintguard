import { AppState, PermissionsAndroid, Platform } from 'react-native';

import Glint from '@glint';
import { settings } from '@/lib/settings';

import { db } from '../data';
import { liveScan } from './live';
import { createNotice, endScan, refOf } from './notice';
import { widgetOf } from './widget';

// What is seen of the app outside it: the note about a paused scan (101) and the widget of the current place (103). The tile
// (102) and the green widget are the same for everyone, so they need nothing from here.

const UP = 'r3.notice'; // the id of the scan whose note is up: ids only, never a name
const native = typeof Glint.showScanPaused === 'function'; // an older build has none of this

async function askForNotes(): Promise<boolean> {
  settings.set({ askedNotes: true });
  try {
    return (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)) === 'granted';
  } catch {
    return false;
  }
}

function noteBefore() {
  try {
    return refOf(Glint.getPref(UP));
  } catch {
    return null;
  }
}

export const notice = createNotice({
  db,
  show: (n) => {
    try {
      return Glint.showScanPaused(n);
    } catch {
      return false; // the room still offers "Carry on"
    }
  },
  hide: () => {
    try {
      Glint.hideScanPaused();
    } catch {
      // there was none
    }
  },
  ask: askForNotes,
  // Before Android 13 there is nothing to ask. Not while the app is hidden: the question would wait for them out of nowhere
  mayAsk: () => native && Number(Platform.Version) >= 33 && !settings.get().askedNotes && AppState.currentState === 'active',
  undecided: () => liveScan.get()?.undecided === true && AppState.currentState === 'active',
  remember: (id) => {
    try {
      Glint.setPref(UP, id ?? '');
    } catch {
      // then the note stays until it is pressed
    }
  },
}, native ? noteBefore() : null);

let ending = false;
/** End was pressed on the note, now or while the app was closed. */
async function takeEnd(): Promise<void> {
  if (ending || db.getPlaces().state !== 'ready') return;
  const scan = refOf(Glint.takeScanEnded());
  if (!scan) return;
  ending = true;
  try {
    const live = liveScan.get();
    if (live?.scanId === scan.scanId) await live.finish();
    await db.load(scan.placeId);
    endScan(db, scan);
  } finally {
    ending = false;
  }
}

let said: string | null = null;
/** Only when its words change. While the store isn't open nothing is known, so it stays as it is. */
function tellWidget() {
  const { state, places } = db.getPlaces();
  const locked = settings.get().appLock;
  if (state !== 'ready' && !locked) return;
  const content = widgetOf(places, locked);
  const words = JSON.stringify(content);
  if (words === said) return;
  said = words;
  Glint.setWidget(content).catch(() => {
    if (said === words) said = null; // the next change tries again
  });
}

let started = false;
/** Once, by the root layout. */
export function startOutside(): void {
  if (started || !native) return;
  started = true;
  const before = notice.following();
  let loaded = false;
  const look = () => {
    if (!loaded && db.getPlaces().state === 'ready') {
      loaded = true;
      if (before) void db.load(before.placeId).then(notice.look);
      void takeEnd();
    }
    tellWidget();
    notice.look();
  };
  db.subscribe(look);
  settings.subscribe(tellWidget);
  Glint.addListener('onScanNotice', () => void takeEnd());
  AppState.addEventListener('change', (s) => {
    if (s === 'active') {
      void takeEnd();
      notice.retry();
    } else notice.look();
  });
  look();
}
