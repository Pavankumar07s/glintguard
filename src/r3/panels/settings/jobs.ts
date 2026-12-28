import Glint, { type BackupProgress } from '@glint';
import { settings } from '@/lib/settings';
import { store } from '@/lib/store';

import { COMMON } from '../../data/copy';
import { DATA, EXPORT, JOB, RESTORE, WIPE } from '../../data/copySettings';
import { db } from '../../data';
import { longDate, zoneAt } from '../../data/dates';
import { exportEntries } from '../../data/exportFiles';
import { SCHEMA } from '../../data/records';
import { planRestore } from '../../data/restore';
import type { KeepFor, PlaceRecord } from '../../data/types';
import { fx } from '../../fx';
import { message } from '../../parts';
import { work } from '../../update/work';
import { codeOf, jobError } from './states';

// The work of "Your data". It doesn't belong to a panel, because the page under it can change while it runs: after a backup was
// brought back, the empty home opens the last room.

/** "GlintGuard backup 27 December 2026": when it was made, nothing about what is in it. */
const fileName = (what: string, ending: string) => `GlintGuard ${what} ${longDate(Date.now(), zoneAt(Date.now()))}.${ending}`;

/** A job that failed: why, and the way to do it again (088). */
export function sayFailed(text: string, again?: () => void) {
  fx('no');
  message.show({ text, icon: 'bad', ...(again ? { action: JOB.tryAgain, onAction: again } : {}) });
}

/** Everything that was changed must be in the file, or on the phone before it is read again. */
const notStored = () => (db.getPlaces().saveError === 'full' ? JOB.noSpace : COMMON.notSaved);

// ---- backup ----

export type BackupEnd = { end: 'saved'; skipped: number } | { end: 'stopped' } | { end: 'failed'; text: string };

/** One at a time. Glint.cancelBackup() stops it. */
export const backUp = (password: string, onProgress: (p: BackupProgress) => void): Promise<BackupEnd> => work.during(() => makeBackup(password, onProgress));
async function makeBackup(password: string, onProgress: (p: BackupProgress) => void): Promise<BackupEnd> {
  if (!(await db.flush())) return { end: 'failed', text: notStored() };
  const sub = Glint.addListener('onBackup', onProgress);
  try {
    const made = await Glint.makeBackup(fileName('backup', 'glintbackup'), password, SCHEMA);
    return made ? { end: 'saved', skipped: made.skipped } : { end: 'stopped' };
  } catch (e) {
    const text = jobError(codeOf(e));
    return text === null ? { end: 'stopped' } : { end: 'failed', text };
  } finally {
    sub.remove();
  }
}

export type RestoreEnd = { end: 'back'; places: number; missing: number; already: number } | { end: 'stopped' } | { end: 'failed'; text: string; wrong: boolean };

/** `stopped` is asked between reading the file and adding what is in it: from there on it runs to its end. */
export const bringBack = (uri: string, password: string, on: RestoreNews): Promise<RestoreEnd> => work.during(() => restore(uri, password, on));
type RestoreNews = { progress: (p: BackupProgress) => void; adding: () => void; stopped: () => boolean };
async function restore(uri: string, password: string, on: RestoreNews): Promise<RestoreEnd> {
  const sub = Glint.addListener('onBackup', on.progress);
  try {
    const info = await Glint.openBackup(uri, password, SCHEMA);
    if (on.stopped()) return { end: 'stopped' };
    on.adding();
    const plan = await db.outside(async () => {
      const p = await planRestore(
        { entries: info.entries, images: info.images, read: (name) => Glint.readBackup(name) },
        { places: db.getPlaces().places, read: (name) => Glint.vaultRead(name) },
      );
      if (p.places > 0) await Glint.restoreBackup({ mode: 'merge', prefer: 'phone', skip: p.skip, write: p.write });
      return p;
    });
    return { end: 'back', places: plan.places, already: plan.already, missing: plan.unreadable + info.skipped };
  } catch (e) {
    const code = codeOf(e);
    const text = code === 'E_STORE_UNSAVED' ? notStored() : jobError(code);
    return text === null ? { end: 'stopped' } : { end: 'failed', text, wrong: code === 'E_BACKUP_PASSWORD' };
  } finally {
    sub.remove();
    void Glint.closeBackup().catch(() => {});
  }
}

/** "3 places are back" */
export function sayBack(r: Extract<RestoreEnd, { end: 'back' }>) {
  const what = r.places > 0 ? RESTORE.back(r.places) : r.already > 0 ? RESTORE.already : r.missing > 0 ? '' : RESTORE.empty;
  fx(r.places > 0 ? 'done' : 'no');
  // Said for as long as it takes to read: what is missing must not go by unseen
  message.show({
    text: [what, r.missing > 0 ? RESTORE.missing(r.missing) : ''].filter(Boolean).join('. '), icon: r.missing > 0 || r.places === 0 ? 'bad' : 'ok',
    ...(r.missing > 0 ? { action: COMMON.close } : {}),
  });
}

// ---- export ----

let exporting = false;

export async function exportEverything(): Promise<void> {
  if (exporting) return;
  exporting = true;
  await work.during(packEverything);
}
async function packEverything(): Promise<void> {
  let doing = 0;
  try {
    const { places } = db.getPlaces();
    const recs: PlaceRecord[] = [];
    for (const p of places) {
      await db.load(p.id);
      const { rec } = db.getPlace(p.id); // without what is being deleted
      if (rec) recs.push(rec);
    }
    if (recs.length === 0) {
      if (places.length === 0) message.show({ text: EXPORT.nothing });
      else sayFailed(EXPORT.savedWithoutAny);
      return;
    }
    fx('tick');
    doing = message.show({ text: EXPORT.doing, icon: 'work', stay: true });
    const made = await Glint.exportFiles(fileName('export', 'zip'), exportEntries(recs));
    if (!made) return message.hide(doing);
    const without = made.skipped + places.length - recs.length;
    fx('fly');
    message.show({ text: without > 0 ? EXPORT.savedWithout(without) : EXPORT.saved, icon: without > 0 ? 'bad' : 'ok', ...(without > 0 ? { action: COMMON.close } : {}) });
  } catch (e) {
    sayFailed(jobError(codeOf(e)) ?? JOB.failed, () => void exportEverything());
  } finally {
    exporting = false;
  }
}

// ---- keeping and deleting ----

/**
 * "Keep scans for". Old scans go when the message has gone, so a slip of the finger can be taken back; if the app is closed
 * before that, the next start does it.
 */
export function keepScansFor(keepFor: KeepFor): void {
  const before = settings.get().keepFor;
  if (keepFor === before) return;
  settings.set({ keepFor });
  if (keepFor === 'always') message.show({ text: DATA.keepAlways, icon: 'ok' });
  else {
    message.show({
      text: DATA.keepNow(DATA.keep[keepFor]), action: COMMON.undo, onAction: () => settings.set({ keepFor: before }),
      onGone: () => void db.cleanUp(settings.get().keepFor).catch(() => 0),
    });
  }
}

/**
 * "Delete every scan": places, photos, reports, the scans of the older screens and files made for sharing. The country goes too,
 * because it says where someone was. How the app sounds and looks stays: a phone that was silent must not make noise after this.
 */
export const deleteEverything = (): Promise<void> => work.during(wipeEverything);
async function wipeEverything(): Promise<void> {
  message.show({ text: WIPE.doing, icon: 'work', stay: true });
  const gone = await db.wipe();
  store.clear(); // and with it what the AI wrote about them
  settings.set({ country: null });
  if (!gone) return sayFailed(WIPE.notAll, () => void deleteEverything());
  fx('off');
  message.show({ text: WIPE.done, icon: 'ok' });
}
