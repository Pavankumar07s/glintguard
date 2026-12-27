import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { View } from 'react-native';

import { LockGate } from '@/r3/lock/LockGate';
import { startOutside } from '@/r3/outside';
import { startStore } from '@/r3/shell/start';
import { C } from '@/ui/theme';

export default function RootLayout() {
  const [loaded] = useFonts({
    'Geist-Regular': require('../../assets/fonts/Geist-Regular.ttf'),
    'Geist-Medium': require('../../assets/fonts/Geist-Medium.ttf'),
    'Geist-SemiBold': require('../../assets/fonts/Geist-SemiBold.ttf'),
    'IBMPlexMono-Regular': require('../../assets/fonts/IBMPlexMono-Regular.ttf'),
    'IBMPlexMono-Medium': require('../../assets/fonts/IBMPlexMono-Medium.ttf'),
    'RedHatDisplay-Bold': require('../../assets/r3/fonts/RedHatDisplay-Bold.ttf'),
    'RedHatText-Regular': require('../../assets/r3/fonts/RedHatText-Regular.ttf'),
    'RedHatText-Medium': require('../../assets/r3/fonts/RedHatText-Medium.ttf'),
    'RedHatText-SemiBold': require('../../assets/r3/fonts/RedHatText-SemiBold.ttf'),
    'RedHatText-Bold': require('../../assets/r3/fonts/RedHatText-Bold.ttf'),
  });
  useEffect(() => {
    startStore();
    startOutside();
  }, []);
  if (!loaded) return <View style={{ flex: 1, backgroundColor: C.base }} />;
  const dev = { headerShown: false };
  return (
    <LockGate>
      <StatusBar style="light" />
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
