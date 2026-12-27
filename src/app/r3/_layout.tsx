import { Stack } from 'expo-router';

import { WideFrame } from '@/r3/screens/WideFrame';
import { useReducedMotion } from '@/r3/springs';
import { K } from '@/r3/tokens';

/** Round 3 screens: /r3/... Each file here is thin, the screens are in src/r3/screens. */
export default function R3Layout() {
  const still = useReducedMotion();
  return (
    <WideFrame>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: K.night }, animation: still ? 'none' : 'fade' }} />
    </WideFrame>
  );
}
