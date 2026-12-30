import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, PermissionsAndroid } from 'react-native';

import Glint from '@glint';

import { nextPermission, type PermissionEvent, type PermissionStatus } from './permission';

const NAMES = {
  camera: PermissionsAndroid.PERMISSIONS.CAMERA,
  /** at the first tap on the microphone button, never before */
  microphone: PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
  /** Android 17 and later, and only when Glint.localNetworkPermissionNeeded(): elsewhere Android knows no such permission */
  network: 'android.permission.ACCESS_LOCAL_NETWORK' as typeof PermissionsAndroid.PERMISSIONS.CAMERA,
} as const;

export type Permission = {
  /**
   * checking: show nothing about it yet. ask: call ask() when a scan starts. refused: said no once, ask() may be offered
   * again. blocked: refused for good, only openSettings() helps. granted: go.
   */
  status: PermissionStatus;
  /** Android's own dialog. Call it only when the user starts something that needs it. Never rejects. */
  ask: () => Promise<PermissionStatus>;
  /** This app in Android's settings. `status` follows by itself when the user comes back. */
  openSettings: () => void;
};

/** Looks at the permission without asking, now and each time the app comes back to the front. */
export function usePermission(kind: keyof typeof NAMES): Permission {
  const name = NAMES[kind];
  const [status, setStatus] = useState<PermissionStatus>('checking');
  const now = useRef<PermissionStatus>('checking');
  const asking = useRef<Promise<PermissionStatus> | null>(null);
  const alive = useRef(false);

  const put = useCallback((e: PermissionEvent) => {
    now.current = nextPermission(now.current, e);
    if (alive.current) setStatus(now.current);
    return now.current;
  }, []);

  useEffect(() => {
    alive.current = true;
    const look = () => {
      if (asking.current) return; // the dialog is open, and its answer says more
      PermissionsAndroid.check(name).then(
        (granted) => {
          if (!asking.current) put({ type: 'checked', granted });
        },
        () => put({ type: 'checked', granted: false }),
      );
    };
    look();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') look();
    });
    return () => {
      alive.current = false;
      sub.remove();
    };
  }, [name, put]);

  const ask = useCallback(() => {
    asking.current ??= PermissionsAndroid.request(name)
      .then((result) => put({ type: 'answered', result }), () => put({ type: 'answered', result: 'denied' }))
      .finally(() => { asking.current = null; });
    return asking.current;
  }, [name, put]);

  const openSettings = useCallback(() => {
    if (!Glint.openAppSettings()) Linking.openSettings().catch(() => {});
  }, []);

  return { status, ask, openSettings };
}
