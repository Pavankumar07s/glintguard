import type { ImageSourcePropType } from 'react-native';

// Made by tools/make_intro_views.py, at the size they are drawn: about 23 MB when all of them are open.
export const FIND: ImageSourcePropType = require('../../../../assets/r3/intro/find.jpg');
/** By WALK[k].file; 0 is find.jpg itself. */
export const WALKS: Record<number, ImageSourcePropType> = {
  2: require('../../../../assets/r3/intro/walk-2.jpg'),
  3: require('../../../../assets/r3/intro/walk-3.jpg'),
  4: require('../../../../assets/r3/intro/walk-4.jpg'),
  5: require('../../../../assets/r3/intro/walk-5.jpg'),
  6: require('../../../../assets/r3/intro/walk-6.jpg'),
  7: require('../../../../assets/r3/intro/walk-7.jpg'),
};
export const CLOCKS: { sharp: ImageSourcePropType; soft: ImageSourcePropType } = {
  sharp: require('../../../../assets/r3/intro/clock.jpg'), soft: require('../../../../assets/r3/intro/clock-soft.jpg'),
};
export const MACROS: { sharp: ImageSourcePropType; soft: ImageSourcePropType } = {
  sharp: require('../../../../assets/r3/intro/macro.jpg'), soft: require('../../../../assets/r3/intro/macro-soft.jpg'),
};
export const WAVE: ImageSourcePropType = require('../../../../assets/r3/intro/wave.png');
