import { useIsFocused } from 'expo-router';

import { useLocked } from '../lock/lock';

/** This page is the one that is seen, and App lock isn't over it. For everything that must not run unseen: camera, light, back. */
export const useInFront = (): boolean => {
  const focused = useIsFocused();
  return !useLocked() && focused;
};
