import { useEffect, useState } from 'react';
import { PermissionsAndroid } from 'react-native';

export function useCameraPermission() {
  const [granted, setGranted] = useState<boolean | null>(null);
  useEffect(() => {
    PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA).then((r) =>
      setGranted(r === PermissionsAndroid.RESULTS.GRANTED),
    );
  }, []);
  return granted;
}
