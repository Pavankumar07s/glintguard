import { settings } from '@/lib/settings';

import { db } from '../data';

let started = false;
let tidied = false;

/** Once, as soon as the store is open, however often that had to be tried. */
function tidyWhenReady() {
  if (tidied || db.getPlaces().state !== 'ready') return;
  tidied = true;
  // Deletes that were cut off are finished by open() itself.
  void db.cleanUp(settings.get().keepFor).catch(() => 0).then(() => db.removeStrayRoomPictures());
}

/**
 * Called once by the root layout: opens the store, finishes deletes the last run left behind, removes scans older than "Keep
 * scans for", and room pictures no room uses. If the store can't be opened, usePlaces() says 'failed': offer "Try again"
 * with db.open().
 */
export function startStore(): void {
  if (started) return;
  started = true;
  db.subscribe(tidyWhenReady);
  void db.open();
}
