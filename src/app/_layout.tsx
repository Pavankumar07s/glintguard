import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';

import { LockGate } from '@/r3/lock/LockGate';
import { startOutside } from '@/r3/outside';
import { startStore } from '@/r3/shell/start';
import { startUpdates, UpdateWatch } from '@/r3/update';
import { C } from '@/ui/theme';

// The fonts are in the app itself: app.json, plugin expo-font. The name of the file is the name of the family.
export default function RootLayout() {
  useEffect(() => {
    startStore();
    startOutside();
    startUpdates();
  }, []);
  const dev = { headerShown: false };
  return (
    <LockGate>
      <StatusBar style="light" />
      <UpdateWatch />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: C.base }, animation: 'fade' }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="r3" />
        <Stack.Screen name="intro" />
        <Stack.Screen name="welcome" />
        <Stack.Screen name="scan" />
        <Stack.Screen name="infrared" />
        <Stack.Screen name="wifi" />
        <Stack.Screen name="room" />
        <Stack.Screen name="room-result" options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="find" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="result" options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="spot" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="report" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="settings" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="guide" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="dark-trigger" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="twolight" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="r3-parts" options={{ ...dev, title: 'Round 3 parts' }} />
        <Stack.Screen name="probe" options={{ ...dev, title: 'Camera probe' }} />
        <Stack.Screen name="sync" options={{ ...dev, title: 'Torch sync test' }} />
        <Stack.Screen name="parity" options={{ ...dev, title: 'Pipeline parity' }} />
      </Stack>
    </LockGate>
  );
}
