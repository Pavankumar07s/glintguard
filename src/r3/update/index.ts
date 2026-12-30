import { router, usePathname } from 'expo-router';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import Glint, { GlintUpdate } from '@glint';
import { settings } from '@/lib/settings';

import { db } from '../data';
import { UPDATES } from '../data/copySettings';
import { notice } from '../outside';
import { liveScan } from '../outside/live';
import { message } from '../parts/Message';
import type { RoomWork } from '../shell/roomLook';
import { somethingRuns, updateView } from './rules';
import { createUpdater } from './updater';
import { work } from './work';

// New versions of the app from its GitHub releases. The rules are in rules.ts and updater.ts, what the phone does in AppUpdate.kt.

const KEY = 'r3.update';

/** A room still gets its distances, because the phone was hot, or its real floor. What the distances are made of is only in memory (RoomLater.kt), and work on a floor would begin again (RoomFloor.kt). */
function roomWaits(): boolean {
  try {
    const s = Glint.depthStatus() as Partial<RoomWork>;
    return !!s.later || s.floor?.state === 'coming' || s.floor?.inside === 'coming';
  } catch {
    return false; // an older build
  }
}

export const updater = createUpdater({
  native: GlintUpdate,
  read: () => {
    try {
      return Glint.getPref(KEY);
    } catch {
      return null;
    }
  },
  write: (text) => {
    try {
      Glint.setPref(KEY, text);
    } catch {
      // then it looks again after the next start
    }
  },
  now: Date.now,
  after: (ms, fn) => void setTimeout(fn, ms),
  wants: () => ({ look: settings.get().updateLook, install: settings.get().updateInstall }),
  busy: () => liveScan.get() !== null || work.runs() || roomWaits(),
  paused: () => notice.following() !== null,
  store: () => db.flush(),
});

let started = false;
/** Once, by the root layout. */
export function startUpdates(): void {
  if (started || !GlintUpdate) return;
  started = true;
  GlintUpdate.addListener('onUpdate', updater.heard);
  const model = (e: { state: string }) => {
    if (e.state === 'downloading' || e.state === 'verifying') updater.modelDownload(true);
    else setTimeout(() => updater.modelDownload(false), 1000); // the last event comes a moment before the download is over
  };
  Glint.addListener('onAiDownload', model);
  Glint.addListener('onDepthDownload', model);
  AppState.addEventListener('change', (s) => {
    if (s === 'active') updater.shown();
    else if (s === 'background') void updater.hidden().catch(() => {});
  });
  try {
    updater.start();
    sayNews(); // the first page can be there already
  } catch (e) {
    if (__DEV__) console.warn('updates', e); // the app works without them
  }
}

/** What a page that is in front looks like to an update. quiet: nothing is open over it. serious: one of the safety panels. */
export type PageNow = 'quiet' | 'panel' | 'serious';
/** Beside each other in a wide window there are two. */
const pages = new Map<object, PageNow>();
let pathRuns = false;
function tell() {
  updater.setRunning(pathRuns || [...pages.values()].includes('serious'));
  updater.setQuiet(calm());
  sayNews();
}

/** In the root layout: pages on which something runs stop a download, and nothing starts there. */
export function UpdateWatch(): null {
  const runs = somethingRuns(usePathname());
  useEffect(() => {
    pathRuns = runs;
    tell();
  }, [runs]);
  return null;
}

/** For PanelScreen. Null = it isn't in front. */
export function usePageNow(now: PageNow | null): void {
  const [me] = useState(() => ({}));
  useEffect(() => {
    if (now) pages.set(me, now);
    else pages.delete(me);
    tell();
  }, [me, now]);
  useEffect(() => () => {
    pages.delete(me);
    tell();
  }, [me]);
}

let saying = false;
/**
 * "Updated to", once. The app opens on the last room, and the line about it is in the places (UpdateLine): so where that line isn't,
 * the message at the top says it, and leads there when there are notes.
 */
function sayNews() {
  if (saying || !updater.get().news || !calm()) return;
  saying = true;
  setTimeout(() => {
    saying = false;
    const { news } = updater.get();
    if (!news || !calm() || !updater.newsShown()) return; // the line was there first, or the next quiet page says it
    message.show({
      text: UPDATES.done(news.versionName), icon: 'ok',
      ...(news.notes.length > 0 ? { action: UPDATES.seeNew, onAction: () => router.dismissTo('/r3/places') } : {}),
    });
  }, 1200);
}
const calm = () => !pathRuns && pages.size > 0 && [...pages.values()].every((p) => p === 'quiet');

export const useUpdates = () => useSyncExternalStore(updater.subscribe, updater.get);

/** What Settings says. The time is that of opening it: "Up to date" holds for days. */
export function useUpdateView() {
  const [opened] = useState(Date.now);
  return updateView(useUpdates(), opened);
}
