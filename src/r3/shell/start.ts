import Glint from '@glint';

import { settings } from '@/lib/settings';

import { db } from '../data';
import { createSmallPictures } from './smallPictures';

/** After a start the first screen comes first. */
const SMALL_AFTER_MS = 4000;
const small = createSmallPictures({ db, make: (id, marks) => Glint.roomThumb(id, marks) });
/** False = an older native part */
const canMake = () => typeof Glint.roomThumb === 'function';

let started = false;
let tidied = false;

/** Once, as soon as the store is open, however often that had to be tried. */
function tidyWhenReady() {
  if (tidied || db.getPlaces().state !== 'ready') return;
  tidied = true;
  // Deletes that were cut off are finished by open() itself.
  void db.cleanUp(settings.get().keepFor).catch(() => 0).then(() => db.removeStrayRoomPictures())
    .then(() => {
      if (!canMake()) return;
      setTimeout(() => {
        void small.run();
        db.subscribe(() => void small.run()); // also for a room that was just scanned and has none, or one from before its distances
      }, SMALL_AFTER_MS);
    });
}

/**
 * Called once by the root layout: opens the store, finishes deletes the last run left behind, removes scans older than "Keep
 * scans for", and room pictures no room uses, and makes old small room pictures again. If the store can't be opened,
 * usePlaces() says 'failed': offer "Try again" with db.open().
 */
export function startStore(): void {
  if (started) return;
  started = true;
  db.subscribe(tidyWhenReady);
  Glint.addListener('onRoomShape', (e) => { if (e.layout && canMake()) small.shaped(e.pictureId); });
  void db.open();
}
