import { Stack } from 'expo-router';

import { useReducedMotion } from '@/r3/springs';
import { K } from '@/r3/tokens';

/** Round 3 screens: /r3/... Each file here is thin, the screens are in src/r3/screens. */
export default function R3Layout() {
  const still = useReducedMotion();
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: K.night }, animation: still ? 'none' : 'fade' }} />;
}
