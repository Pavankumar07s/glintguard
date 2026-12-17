import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { colors } from '@/lib/theme';

export default function RootLayout() {
  return (
    <>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.bg },
          headerShadowVisible: false,
          contentStyle: { backgroundColor: colors.bg },
        }}
      >
        <Stack.Screen name="index" options={{ title: 'GlintGuard' }} />
        <Stack.Screen name="scan" options={{ headerShown: false }} />
        <Stack.Screen name="result" options={{ title: 'Result' }} />
        <Stack.Screen name="spot" options={{ title: 'Close-up' }} />
        <Stack.Screen name="guide" options={{ title: 'Guide' }} />
        <Stack.Screen name="probe" options={{ title: 'Camera probe' }} />
        <Stack.Screen name="sync" options={{ title: 'Torch sync test' }} />
        <Stack.Screen name="parity" options={{ title: "Pipeline parity" }} />
      </Stack>
    </>
  );
}
