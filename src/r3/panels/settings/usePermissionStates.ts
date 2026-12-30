import { useEffect, useState } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';

import Glint from '@glint';

import { allPermissions, type PermissionRow, type PermissionState } from './states';

const LOCAL_NETWORK = 'android.permission.ACCESS_LOCAL_NETWORK';

/** Asks nothing: only looks. */
async function has(name: string): Promise<boolean | null> {
  try {
    return await PermissionsAndroid.check(name as Parameters<typeof PermissionsAndroid.check>[0]);
  } catch {
    return null;
  }
}

async function look(): Promise<Record<PermissionRow, PermissionState>> {
  const { CAMERA, RECORD_AUDIO, POST_NOTIFICATIONS } = PermissionsAndroid.PERMISSIONS;
  const asksNotifications = Number(Platform.Version) >= 33;
  // Missing in an older build, which has no such permission either
  const localNetwork = typeof Glint.localNetworkPermissionNeeded === 'function' && Glint.localNetworkPermissionNeeded();
  // Without speech on the phone itself the microphone is never asked for
  const speech = typeof Glint.speechAvailable === 'function' && Glint.speechAvailable();
  const [camera, microphone, wifi, notifications] = await Promise.all([
    has(CAMERA), has(RECORD_AUDIO), localNetwork ? has(LOCAL_NETWORK) : null, asksNotifications ? has(POST_NOTIFICATIONS) : null,
  ]);
  const all = allPermissions({ camera, microphone, wifi, notifications, localNetwork });
  return speech ? all : { ...all, microphone: 'notNeeded' };
}

/** The real state now, and again each time the app comes back from Android's settings. Null = not looked yet. */
export function usePermissionStates(): Record<PermissionRow, PermissionState> | null {
  const [states, setStates] = useState<Record<PermissionRow, PermissionState> | null>(null);
  useEffect(() => {
    let live = true;
    const again = () => void look().then((s) => { if (live) setStates(s); }, () => {});
    again();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') again(); });
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return states;
}
