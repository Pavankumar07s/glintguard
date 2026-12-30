import Glint from '@glint';

import { sharpOn } from '../shell/roomLook';
import type { DepthWhy } from './depth';

/** What stands in the way of the depth model at this moment. Without sharp pictures (Settings, Developer) nothing asks for it. */
export function depthNow(): DepthWhy {
  try {
    return sharpOn({ get: (key) => Glint.getPref(key) }) ? Glint.depthStatus().whyNot : 'off';
  } catch {
    return 'off'; // an older native part
  }
}
